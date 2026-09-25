import { DatabaseClient, pool } from "@workspace/db";
import type { NextFunction, Request, Response } from "express";
import { logger } from "./logger";

// Session-level shared/exclusive lock coordinates ALL application processes.
// A dedicated connection avoids exhausting the query pool while holding a lock.
const KEY = "resident-duplicate-merge-write-barrier-v1";
export type DuplicateBarrierRelease = (() => Promise<void>) & { assertHeld: () => Promise<void> };
export async function acquireDuplicateWriteBarrier(exclusive = false): Promise<DuplicateBarrierRelease> {
  const client = new DatabaseClient({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const fn = exclusive ? "pg_try_advisory_lock" : "pg_try_advisory_lock_shared";
    const result = await client.query(`SELECT ${fn}(hashtextextended($1,0)) AS ok`, [KEY]);
    if (!result.rows[0].ok) throw new Error("A duplicate merge or another resident mutation is active. Retry after it finishes.");
    if (!exclusive) {
      const unresolved = await client.query("SELECT 1 FROM duplicate_resident_locks LIMIT 1");
      if (unresolved.rows.length) throw new Error("A duplicate merge requires recovery. Resident mutations are paused to preserve its remote and local evidence.");
    }
    return Object.assign(async () => { await client.end(); }, {
      assertHeld: async () => { await client.query("SELECT 1"); },
    });
  } catch (error) { await client.end(); throw error; }
}

export async function withDuplicateWriteBarrier<T>(task: () => Promise<T>): Promise<T | undefined> {
  let release: () => Promise<void>;
  try { release = await acquireDuplicateWriteBarrier(); }
  catch {
    logger.warn("Background work was not started: duplicate merge/recovery write barrier is closed or unavailable.");
    return undefined;
  }
  try { return await task(); } finally { await release(); }
}

/** Mount before public registration as well as staff/import/sync mutations. */
export async function duplicateWriteBarrierMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const path = (req.originalUrl || req.url).split("?")[0]!;
  if (["GET", "HEAD", "OPTIONS"].includes(req.method) || /^\/api\/duplicates(?:\/|$)/.test(path) ||
    // Plate preview/cancel are local-only. Start obtains its own exclusive
    // background barrier retained until the last in-flight plate has settled.
    /^\/api\/plate-push(?:\/|$)/.test(path) ||
    /^\/api\/auth\/(?:login|logout)(?:\/|$)/.test(path)) { next(); return; }
  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireDuplicateWriteBarrier();
    let finished = false;
    const close = () => {
      if (finished) return;
      finished = true;
      void release!().catch(() => undefined);
    };
    res.once("finish", close);
    // On an abandoned connection the handler can still be writing. Do NOT
    // release on "close"; retain the lock until finish or process termination.
    const restoringMerged = path.match(/^\/api\/residents\/(\d+)\/unarchive\/?$/);
    if (restoringMerged) {
      const resident = await pool.query("SELECT merged_into FROM residents WHERE id=$1", [Number(restoringMerged[1])]);
      if (resident.rows[0]?.merged_into) {
        res.status(409).json({ error: "A merged secondary profile cannot be restored. Use its retained primary resident." });
        return;
      }
    }
    next();
  } catch {
    if (release) await release();
    res.status(409).json({ error: "Resident changes are temporarily locked by duplicate review/recovery or another mutation. Retry after the active operation completes." });
  }
}