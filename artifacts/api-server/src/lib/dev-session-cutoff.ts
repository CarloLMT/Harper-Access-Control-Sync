import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const path = resolve(process.env.REPL_HOME || process.cwd(), ".local/dev-session-cutoff");
let cutoff = 0;
if (process.env.NODE_ENV === "development" && existsSync(path)) {
  const value = Number(readFileSync(path, "utf8"));
  // An unreadable/invalid recovery cutoff must never resurrect old sessions.
  cutoff = Number.isFinite(value) && value > 0 ? value : Number.POSITIVE_INFINITY;
}
export function sessionPredatesDevRestore(iat: number): boolean {
  return process.env.NODE_ENV === "development" && (!Number.isFinite(iat) || iat <= cutoff);
}
export function invalidateDevSessions(): void {
  if (process.env.NODE_ENV !== "development") throw new Error("Development session invalidation is disabled.");
  const value = Date.now();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, String(value), { mode: 0o600 });
  cutoff = value;
}