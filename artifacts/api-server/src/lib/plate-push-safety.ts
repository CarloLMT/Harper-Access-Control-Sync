export interface PlateRow {
  rowKey: string; residentId: number; siteLabel: "East" | "West";
  currentName: string | null; currentPlates: string[]; archived: boolean;
  siteId: number | null; siteSlug: string | null; siteName: string | null;
  mappedUserId: string | null; eligible: boolean; blockedReasons: string[];
}
export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
export function platePreviewSelection(rows: PlateRow[]) {
  const executableKeys = rows.filter(row => row.eligible).map(row => row.rowKey).sort();
  const gateCounts: Record<string, number> = {};
  rows.filter(row => row.eligible).forEach(row => {
    gateCounts[row.siteLabel] = (gateCounts[row.siteLabel] ?? 0) + 1;
  });
  return { rows, executableKeys, eligibleCount: executableKeys.length,
    blockedCount: rows.length - executableKeys.length, gateCounts };
}
export function plateSchemaUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const current = error as { code?: string; cause?: unknown };
  return current.code === "42703" || current.code === "42P01"
    || (!!current.cause && current.cause !== error && plateSchemaUnavailable(current.cause));
}
// Compare exact microsecond identity witnesses, never a mutable name or ID alone.
export function reconcilePlateMembership(
  cohort: readonly { residentId: number; createdAt: string }[],
  residents: readonly { id: number; createdAt: string }[],
) {
  const current = new Map(residents.map(r => [r.id, r.createdAt]));
  const witness = (value: string) => {
    const [seconds, fraction = ""] = value.replace(/(?:\+00:00|Z)$/, "").split(".");
    return `${seconds}.${fraction.padEnd(6, "0")}`;
  };
  const matchedIds: number[] = [];
  let missing = 0, mismatched = 0;
  for (const ref of cohort) {
    const date = current.get(ref.residentId);
    if (!date) missing++;
    else if (witness(date) !== witness(ref.createdAt)) mismatched++;
    else matchedIds.push(ref.residentId);
  }
  return { matchedIds, missing, mismatched };
}
export function selectedPlateKeys(input: unknown, known: ReadonlySet<string>): string[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 4142
    || input.some(k => typeof k !== "string" || !known.has(k))) {
    throw new Error("Select valid cohort resident/gate keys");
  }
  return [...new Set(input as string[])].sort();
}
export function validPlate(plate: string): boolean {
  return /^[A-Z0-9]{2,10}$/.test(plate)
    && !["NONE", "NULL", "UNKNOWN", "NOPLATE", "NA", "TEMP", "TBD"].includes(plate);
}
export function plateBlockers(input: {
  residentPresent: boolean; archived: boolean;
  siteActive: boolean; supported: boolean; authenticated: boolean;
  mappedUserId: string | null; mappingCount: number; sharedAccount: boolean; duplicateName: boolean;
  mergeLocked: boolean; currentPlates: string[]; sharedPlate: boolean;
}): string[] {
  const checks: Array<[boolean, string]> = [
    [!input.residentPresent, "Resident ID missing from current database"],
    [input.archived, "Resident archived or merged"],
    [!input.siteActive, "Configured gate is absent or inactive"],
    [!input.supported, "No supported Access plate-write gate configuration"],
    [!input.authenticated, "Gate authentication is not configured"],
    [!input.mappedUserId || input.mappingCount !== 1, "Missing or ambiguous current per-site account mapping; accounts are never created"],
    [input.sharedAccount, "Site account mapped to multiple residents"],
    // Names are not unique identifiers. An established exclusive site mapping,
    // merge guards and strict remote identity/ownership checks authorize writes.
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