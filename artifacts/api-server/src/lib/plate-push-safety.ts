export interface PlateRow {
  rowKey: string; residentId: number; siteLabel: "East" | "West"; batch: string; reason: string;
  csvName: string; csvPlates: readonly string[]; hasBadPlate: boolean;
  currentName: string | null; currentPlates: string[]; archived: boolean;
  siteId: number | null; siteSlug: string | null; siteName: string | null;
  mappedUserId: string | null; eligible: boolean; blockedReasons: string[];
}
export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
export function selectedPlateKeys(input: unknown, known: ReadonlySet<string>): string[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 4142
    || input.some(k => typeof k !== "string" || !known.has(k))) {
    throw new Error("Select 1–4142 valid manifest row keys");
  }
  return [...new Set(input as string[])].sort();
}
export function validPlate(plate: string): boolean {
  return /^[A-Z0-9]{2,10}$/.test(plate)
    && !["NONE", "NULL", "UNKNOWN", "NOPLATE", "NA", "TEMP", "TBD"].includes(plate);
}
export function plateBlockers(input: {
  residentPresent: boolean; archived: boolean; currentName: string | null; csvName: string;
  batch: string; hasBadPlate: boolean; siteActive: boolean; supported: boolean; authenticated: boolean;
  mappedUserId: string | null; mappingCount: number; sharedAccount: boolean; duplicateName: boolean;
  mergeLocked: boolean; currentPlates: string[]; sharedPlate: boolean;
}): string[] {
  const checks: Array<[boolean, string]> = [
    [!input.residentPresent, "Resident ID missing from current database"],
    [input.archived, "Resident archived or merged"],
    [!!input.currentName && nameKey(input.currentName) !== nameKey(input.csvName), "Current database name differs from CSV reference; identity review required"],
    [input.batch !== "NOW", "LATER batch requires review; not authorized for this queue"],
    [input.hasBadPlate, "CSV flags a bad plate; review required"],
    [!input.siteActive, "Configured gate is absent or inactive"],
    [!input.supported, "No supported Access plate-write gate configuration"],
    [!input.authenticated, "Gate authentication is not configured"],
    [!input.mappedUserId || input.mappingCount !== 1, "Missing or ambiguous current per-site account mapping; accounts are never created"],
    [input.sharedAccount, "Site account mapped to multiple residents"],
    [input.duplicateName, "Duplicate active resident name requires identity review"],
    [input.mergeLocked, "Resident locked by reviewed duplicate merge"],
    [!input.currentPlates.length, "No current database vehicle plates"],
    [input.currentPlates.some(p => !validPlate(p)), "Invalid current database plate"],
    [input.sharedPlate, "Plate belongs to multiple database residents"],
  ];
  return checks.filter(([blocked]) => blocked).map(([, reason]) => reason);
}
export interface PlateResult {
  rowKey: string; residentId: number; siteLabel: string;
  status: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  added: number; alreadyPresent: number; error: string | null;
}
export interface PlateRun {
  id: string; status: "running" | "completed" | "cancelled" | "failed" | "interrupted";
  startedAt: string; finishedAt: string | null; total: number; completed: number;
  added: number; alreadyPresent: number; failed: number; cancelRequested: boolean; results: PlateResult[];
}
export function summarizePlateRun(run: PlateRun): void {
  run.completed = run.results.filter(r => !["pending", "running"].includes(r.status)).length;
  run.failed = run.results.filter(r => r.status === "failed").length;
  run.added = run.results.reduce((n, r) => n + r.added, 0);
  run.alreadyPresent = run.results.reduce((n, r) => n + r.alreadyPresent, 0);
}