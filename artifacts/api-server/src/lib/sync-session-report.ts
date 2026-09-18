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
}

export interface SyncSessionReport {
  results: SyncSessionResidentResult[];
}

export function createSyncSessionReport(
  residents: Array<{ id: number; firstName: string; lastName: string }>,
): SyncSessionReport {
  return {
    results: residents.map((resident) => ({
      residentId: resident.id,
      residentName: `${resident.firstName} ${resident.lastName}`.trim(),
      status: "pending",
      message: null,
      siteResults: [],
    })),
  };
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
  };
}