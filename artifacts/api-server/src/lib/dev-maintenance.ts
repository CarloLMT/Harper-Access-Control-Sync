import type { NextFunction, Request, Response } from "express";
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

// The application router installs its cross-process merge barrier at startup.
// Keeping registration separate allows the maintenance unit to remain pure.
let backgroundWriteBarrier: (<T>(task: () => Promise<T>) => Promise<T | undefined>) | undefined;
export function configureBackgroundWriteBarrier(barrier: <T>(task: () => Promise<T>) => Promise<T | undefined>): void {
  backgroundWriteBarrier = barrier;
}

const REQUEST_DRAIN_TIMEOUT_MS = 30_000;
const MAINTENANCE_ALLOWLIST = new Set([
  "/api/backup/restore-status",
  "/api/backup/restore-capabilities",
]);
const UNTRACKED_RESTORE_PATH = "/api/backup/restore";
const PERSIST_MAINTENANCE = process.env["NODE_ENV"] === "development";
const MAINTENANCE_MARKER_PATH = resolve(
  process.env["REPL_HOME"] || process.cwd(),
  ".local/dev-restore-maintenance.json",
);
const interruptedAtModuleLoad =
  PERSIST_MAINTENANCE && existsSync(MAINTENANCE_MARKER_PATH);

let maintenanceActive = interruptedAtModuleLoad;
let activeRequests = 0;
let abandonedRequests = 0;
const activeBackgroundOperations = new Map<string, number>();
const requestDrainWaiters = new Set<{
  resolve: () => void;
  reject: (error: Error) => void;
}>();

function normalizedPath(req: Request): string {
  return (req.originalUrl || req.url).split("?")[0]!.replace(/\/+$/, "") || "/";
}

function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/");
}

function notifyRequestDrain(): void {
  if (activeRequests !== 0) return;
  for (const waiter of requestDrainWaiters) waiter.resolve();
  requestDrainWaiters.clear();
}

function abandonedRequestError(): Error {
  return new Error(
    "Maintenance cannot start because an API connection closed before its handler completed. Restart the server to clear the abandoned request safely; no database replacement was attempted.",
  );
}

function notifyRequestAbandoned(): void {
  for (const waiter of requestDrainWaiters) waiter.reject(abandonedRequestError());
  requestDrainWaiters.clear();
}

async function waitForRequestsToDrain(): Promise<void> {
  if (abandonedRequests > 0) throw abandonedRequestError();
  if (activeRequests === 0) return;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const waiter = {
      resolve: () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        requestDrainWaiters.delete(waiter);
        resolve();
      },
      reject: (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        requestDrainWaiters.delete(waiter);
        reject(error);
      },
    };
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      requestDrainWaiters.delete(waiter);
      reject(new Error(
        "Maintenance could not start because API requests did not finish within 30 seconds. No database replacement was attempted.",
      ));
    }, REQUEST_DRAIN_TIMEOUT_MS);
    timeout.unref();
    requestDrainWaiters.add(waiter);
  });
}

/** True while new API and background work must be held for maintenance. */
export function isMaintenanceActive(): boolean {
  return maintenanceActive;
}

/** True when development maintenance was interrupted by a process restart. */
export function maintenanceWasInterrupted(): boolean {
  return interruptedAtModuleLoad;
}

function persistMaintenanceMarker(): void {
  if (!PERSIST_MAINTENANCE) return;
  mkdirSync(dirname(MAINTENANCE_MARKER_PATH), { recursive: true });
  const temporaryPath = `${MAINTENANCE_MARKER_PATH}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify({
    active: true,
    startedAt: new Date().toISOString(),
    pid: process.pid,
  }), { encoding: "utf8", mode: 0o600, flag: "wx" });
  try {
    renameSync(temporaryPath, MAINTENANCE_MARKER_PATH);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

/**
 * Closes the gate atomically, refuses to interrupt background work, then waits
 * for ordinary API requests to drain. The returned idempotent function reopens
 * the gate.
 */
export async function beginMaintenance(): Promise<() => void> {
  if (maintenanceActive) {
    throw new Error("Maintenance is already active. No database replacement was attempted.");
  }
  if (activeBackgroundOperations.size > 0) {
    throw new Error(
      `Maintenance cannot start while ${activeBackgroundOperations.size} background operation(s) are still running. Wait for them to finish and try again.`,
    );
  }

  // Persist before closing the in-memory gate. A crash from this point forward
  // leaves a fail-closed signal that is independent of the database being
  // replaced.
  persistMaintenanceMarker();

  // JavaScript runs this check-and-set without an await, so no background
  // operation can enter between the check above and closing the gate.
  maintenanceActive = true;
  try {
    await waitForRequestsToDrain();
  } catch (error) {
    if (PERSIST_MAINTENANCE) rmSync(MAINTENANCE_MARKER_PATH, { force: true });
    maintenanceActive = false;
    throw error;
  }

  let released = false;
  return () => {
    if (released) return;
    // Keep the in-memory gate closed if marker removal fails. The caller sees
    // the filesystem error and can report that operator review is required.
    if (PERSIST_MAINTENANCE) rmSync(MAINTENANCE_MARKER_PATH);
    maintenanceActive = false;
    released = true;
  };
}

/**
 * Starts and tracks a detached operation only when the gate is open.
 * Undefined means maintenance prevented the task from being invoked.
 */
export async function runBackgroundOperation<T>(
  name: string,
  task: () => Promise<T>,
): Promise<T | undefined> {
  if (maintenanceActive) return undefined;

  activeBackgroundOperations.set(name, (activeBackgroundOperations.get(name) ?? 0) + 1);
  try {
    return await (backgroundWriteBarrier ? backgroundWriteBarrier(task) : task());
  } finally {
    const remaining = (activeBackgroundOperations.get(name) ?? 1) - 1;
    if (remaining === 0) activeBackgroundOperations.delete(name);
    else activeBackgroundOperations.set(name, remaining);
  }
}

/**
 * Install before attachUser. It blocks all API routes during maintenance except
 * the two restore discovery/status endpoints and accounts for in-flight API
 * requests while maintenance is being acquired.
 */
export function maintenanceMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const path = normalizedPath(req);
  if (!isApiPath(path)) {
    next();
    return;
  }
  if (maintenanceActive) {
    if (MAINTENANCE_ALLOWLIST.has(path)) {
      next();
      return;
    }
    res.status(503).json({
      error: "The API is temporarily unavailable while development database maintenance is in progress.",
    });
    return;
  }
  // Restore returns 202 before maintenance acquisition. Counting it would make
  // beginMaintenance wait on its own initiating request.
  if (path === UNTRACKED_RESTORE_PATH || MAINTENANCE_ALLOWLIST.has(path)) {
    next();
    return;
  }

  activeRequests++;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    activeRequests--;
    notifyRequestDrain();
  };
  const close = () => {
    if (finished) return;
    if (res.writableFinished) {
      finish();
      return;
    }
    // A closed socket does not prove the async handler stopped touching the
    // database. Retain its count permanently and require a process restart
    // rather than permitting a schema replacement on an unknown handler state.
    finished = true;
    abandonedRequests++;
    notifyRequestAbandoned();
  };
  res.once("finish", finish);
  res.once("close", close);
  next();
}