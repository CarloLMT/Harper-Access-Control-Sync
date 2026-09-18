import type { SiteSyncOutcome } from "./sync-engine";

export type SyncSessionStatus = "running" | "completed" | "stopped" | "failed";
export type SyncSessionResidentStatus = "pending" | "passed" | "failed" | "not_attempted";

export interface SyncSessionSiteResult {
  siteId: number;
  siteName: string;
  siteSlug: string;
  success: boolean;
  message: string;
}

export interface SyncSessionResidentResult {
  residentId: number;
  residentName: string;
  status: SyncSessionResidentStatus;
  message: string | null;
  siteResults: SyncSessionSiteResult[];
  /** Sites intentionally targeted for this resident (retry-safe provenance). */
  targetSiteSlugs?: string[];
}

export interface SyncSessionReport {
  results: SyncSessionResidentResult[];
  /** Provenance for replaying a saved run without trusting new client options. */
  catchUp?: boolean;
  retryOf?: string;
}

export function createSyncSessionReport(
  residents: Array<{ id: number; firstName: string; lastName: string }>,
  provenance?: {
    catchUp?: boolean;
    retryOf?: string;
    targetSiteSlugsByResidentId?: Map<number, string[]>;
  },
): SyncSessionReport {
  return {
    ...(provenance?.catchUp !== undefined ? { catchUp: provenance.catchUp } : {}),
    ...(provenance?.retryOf !== undefined ? { retryOf: provenance.retryOf } : {}),
    results: residents.map((resident) => ({
      residentId: resident.id,
      residentName: `${resident.firstName} ${resident.lastName}`.trim(),
      status: "pending",
      message: null,
      siteResults: [],
      ...(provenance?.targetSiteSlugsByResidentId
        ? { targetSiteSlugs: provenance.targetSiteSlugsByResidentId.get(resident.id) ?? [] }
        : {}),
    })),
  };
}

export type RetrySelectionResult =
  | {
      selected: SyncSessionResidentResult[];
      targetSiteSlugsByResidentId: Map<number, string[]>;
    }
  | { error: string; residentIds?: number[] };

/**
 * Derives a retry exclusively from an immutable saved report. A missing site
 * result is a failed target because the source run intended every site in
 * sourceSiteSlugs for every resident.
 */
export function selectFailedSyncSessionResults(
  report: SyncSessionReport,
  sourceSiteSlugs: string[],
  residentIds: number[],
): RetrySelectionResult {
  const resultById = new Map(report.results.map((result) => [result.residentId, result]));
  const nonMembers = residentIds.filter((id) => !resultById.has(id));
  if (nonMembers.length) {
    return { error: "Selection contains residents outside this sync session", residentIds: nonMembers };
  }
  const notFailed = residentIds.filter((id) => resultById.get(id)?.status !== "failed");
  if (notFailed.length) {
    return { error: "Only failed residents from this sync session can be retried", residentIds: notFailed };
  }

  const targetSiteSlugsByResidentId = new Map<number, string[]>();
  const selected = residentIds.map((id) => resultById.get(id)!);
  for (const result of selected) {
    const successfulSlugs = new Set(
      result.siteResults.filter((site) => site.success).map((site) => site.siteSlug),
    );
    const sourceSlugs = new Set(sourceSiteSlugs);
    const intendedSlugs = (result.targetSiteSlugs ?? sourceSiteSlugs)
      .filter((slug) => sourceSlugs.has(slug));
    targetSiteSlugsByResidentId.set(
      result.residentId,
      intendedSlugs.filter((slug) => !successfulSlugs.has(slug)),
    );
  }
  return { selected, targetSiteSlugsByResidentId };
}

function resultFor(report: SyncSessionReport, residentId: number): SyncSessionResidentResult {
  const result = report.results.find((entry) => entry.residentId === residentId);
  if (!result) throw new Error(`Sync session report is missing resident ${residentId}`);
  return result;
}

export function recordSyncSessionNotAttempted(
  report: SyncSessionReport,
  residentId: number,
  reason: string,
): void {
  const result = resultFor(report, residentId);
  result.status = "not_attempted";
  result.message = reason;
  result.siteResults = [];
}

export function recordSyncSessionAttempt(
  report: SyncSessionReport,
  residentId: number,
  succeeded: boolean,
  message: string | null,
  outcomes: SiteSyncOutcome[],
): void {
  const result = resultFor(report, residentId);
  result.status = succeeded ? "passed" : "failed";
  result.message = message;
  result.siteResults = outcomes.map(({ siteId, siteName, siteSlug, success, message: siteMessage }) => ({
    siteId,
    siteName,
    siteSlug,
    success,
    message: siteMessage,
  }));
}

export function finalizeSyncSessionReport(report: SyncSessionReport, reason: string): void {
  for (const result of report.results) {
    if (result.status === "pending") {
      result.status = "not_attempted";
      result.message = reason;
    }
  }
}

export function summarizeSyncSessionReport(report: SyncSessionReport) {
  const succeeded = report.results.filter((result) => result.status === "passed").length;
  const failed = report.results.filter((result) => result.status === "failed").length;
  const notAttempted = report.results.filter((result) => result.status === "not_attempted").length;
  return {
    total: report.results.length,
    completed: succeeded + failed + notAttempted,
    succeeded,
    failed,
    notAttempted,
    ...(report.catchUp !== undefined ? { catchUp: report.catchUp } : {}),
    ...(report.retryOf !== undefined ? { retryOf: report.retryOf } : {}),
  };
}