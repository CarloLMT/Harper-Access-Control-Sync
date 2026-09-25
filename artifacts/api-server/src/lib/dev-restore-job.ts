import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Request, Response } from "express";
import { COOKIE_NAME, verifyToken, type TokenPayload } from "./auth-utils";
import { beginMaintenance, isMaintenanceActive, maintenanceWasInterrupted } from "./dev-maintenance";
import { canReplaceDevelopmentDatabase, replaceDevelopmentFromBackup, SafeReplacementError } from "./dev-backup-replacement";
import { logger } from "./logger";
import { invalidateDevSessions } from "./dev-session-cutoff";
import { isBuiltinAdmin } from "./admin-access";

type State = "pending" | "running" | "succeeded" | "failed" | "interrupted";
interface RestoreJob {
  jobId: string;
  state: State;
  stage: string;
  error?: string;
  safetyBackupName?: string;
  tableCount?: number;
  residentCount?: number;
  owner: string;
}
let currentJob: RestoreJob | undefined;
const statePath = resolve(process.env.REPL_HOME || process.cwd(), ".local/dev-restore-job.json");
if (canReplaceDevelopmentDatabase() && existsSync(statePath)) {
  try { currentJob = JSON.parse(readFileSync(statePath, "utf8")) as RestoreJob; }
  catch { /* The maintenance marker independently keeps interrupted recovery closed. */ }
  if (currentJob?.state === "pending" || currentJob?.state === "running") {
    currentJob.state = "interrupted";
    currentJob.stage = "The server restarted before this recovery was confirmed. Operator review is required.";
  }
}
function persistJob(job: RestoreJob): void {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify(job), { mode: 0o600 });
}
function ownerKey(user: TokenPayload): string {
  return createHash("sha256").update(`${user.userId}:${user.username}`).digest("hex");
}
export function restoreCapabilitiesHandler(req: Request, res: Response): void {
  const raw = req.cookies?.[COOKIE_NAME];
  const user = typeof raw === "string" ? verifyToken(raw) : null;
  res.setHeader("Cache-Control", "no-store");
  if (!user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (!isBuiltinAdmin(user)) {
    res.status(403).json({ error: "Built-in administrator access required" });
    return;
  }
  const replacementAllowed = canReplaceDevelopmentDatabase();
  res.json({ replacementAllowed, reason: replacementAllowed ? undefined : "Database replacement is disabled in production." });
}
export function restoreStatusHandler(req: Request, res: Response): void {
  res.setHeader("Cache-Control", "no-store");
  // Only the pinned administrator's initiator session can poll. No DB lookup
  // here: the restored snapshot may replace that account during the operation.
  const raw = req.cookies?.[COOKIE_NAME];
  const user = typeof raw === "string" ? verifyToken(raw, true) : null;
  if (!user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (!isBuiltinAdmin(user)) {
    res.status(403).json({ error: "Built-in administrator access required" });
    return;
  }
  if (!canReplaceDevelopmentDatabase()) {
    res.status(403).json({ error: "Database replacement is available only in development." });
    return;
  }
  if (currentJob && currentJob.owner !== ownerKey(user)) {
    res.status(404).json({ error: "Restore job not found for this session." });
    return;
  }
  if (maintenanceWasInterrupted()) {
    res.json({ jobId: String(req.query.jobId ?? ""), state: "interrupted",
      stage: "Recovery was interrupted. Development remains paused.",
      error: "Do not retry or restart work. An operator must verify the database and clear maintenance after review." });
    return;
  }
  if (!currentJob) {
    res.json({ state: "idle" });
    return;
  }
  if (currentJob.owner !== ownerKey(user) || (req.query.jobId && req.query.jobId !== currentJob.jobId)) {
    res.status(404).json({ error: "Restore job not found for this session." });
    return;
  }
  const { owner: _owner, ...status } = currentJob;
  res.json(status);
}

export function queueDevelopmentRestore(
  user: TokenPayload, buffer: Buffer, filename: string, response: Response,
): string {
  if (!canReplaceDevelopmentDatabase()) throw new Error("Database replacement is prohibited outside development.");
  if (isMaintenanceActive() || currentJob?.state === "pending" || currentJob?.state === "running") {
    throw new Error("A restore or maintenance operation is already active.");
  }
  const job: RestoreJob = {
    jobId: randomUUID(), state: "pending", stage: "Preparing development recovery",
    owner: ownerKey(user),
  };
  currentJob = job;
  persistJob(job);
  // Begin after POST completes, so multi-minute validation never holds the
  // upload HTTP connection open or depends on the account surviving replacement.
  response.once("finish", () => {
    void (async () => {
      let release: (() => void) | undefined;
      let replacementStarted = false;
      try {
        job.state = "running";
        job.stage = "Pausing development activity";
        release = await beginMaintenance();
        const result = await replaceDevelopmentFromBackup(buffer, filename, (stage) => {
          job.stage = stage;
          if (stage.startsWith("Safety backup saved: ")) job.safetyBackupName = stage.slice("Safety backup saved: ".length);
          if (stage === "Atomically replacing development database") {
            invalidateDevSessions();
            replacementStarted = true;
          }
          persistJob(job);
        });
        Object.assign(job, result, { state: "succeeded", stage: "Development restored and verified. Sign in using an account from the restored backup." });
        persistJob(job);
        logger.info({ jobId: job.jobId, tableCount: result.tableCount }, "Development replacement verified");
      } catch (error) {
        // Never log exception objects from SQL, archives, or connection libraries.
        const failedStage = job.stage;
        const rawCode = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const errorCode = typeof rawCode === "string" && /^[A-Z0-9_]{3,40}$/.test(rawCode)
          ? rawCode : undefined;
        job.state = replacementStarted ? "interrupted" : "failed";
        job.stage = replacementStarted ? "Replacement needs operator review; development remains paused." : `Stopped during: ${failedStage}. Development data was not replaced.`;
        job.error = replacementStarted
          ? "The replacement could not be confirmed. Keep development paused for verification; do not retry."
          : error instanceof SafeReplacementError ||
            (error instanceof Error && /^(Maintenance|A previous API request)/.test(error.message))
            ? error.message : `Restore could not complete this step${errorCode ? ` (${errorCode})` : ""}. Development data was not replaced.`;
        try { persistJob(job); } catch { /* Preserve maintenance if status cannot be saved. */ }
        logger.warn({ jobId: job.jobId, failedStage, errorCode }, "Development replacement did not complete");
      } finally {
        // Uncertain commit/result must fail closed, not resume background UniFi jobs.
        if (job.state !== "interrupted") {
          try { release?.(); }
          catch {
            job.state = "interrupted";
            job.stage = "Development remains paused. An operator must review maintenance status.";
            try { persistJob(job); } catch { /* Marker keeps maintenance closed. */ }
          }
        }
      }
    })();
  });
  return job.jobId;
}