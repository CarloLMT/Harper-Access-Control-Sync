// Client for /api/duplicates (staff only). Mirrors /tmp/duplicate-api-contract.md exactly.
const BASE = "/api/duplicates";

export interface BatchSummary { id: string; createdAt: string; rowCount: number; groupCount: number; source: "database" | "csv"; totalProfiles?: number; activeProfiles?: number; archivedProfiles?: number; mergedProfiles?: number; excludedProfiles?: number }
export interface BatchRow { id: number; confidence: string; source?: { first_name?: string | null; last_name?: string | null; address?: string | null } | null }
export interface BatchGroup { group: string; rows: BatchRow[]; disposition?: string | null }
export interface BatchDetail extends BatchSummary { groups: BatchGroup[]; latestReportId?: string | null }

export interface Move { category: string; sourceId: number | null; recordId: number | string | null; description: string }
export interface SiteAccount { residentId: number; remoteUserId: string | null }
export interface SitePlan { siteId: number | string; name: string; accounts: SiteAccount[]; status: string; detail?: string | null }
export type ResidentProfile = Record<string, unknown> & { id: number };
export interface ReportGroup {
  group: string;
  confidence: string;
  rows: BatchRow[];
  primaryId: number | null;
  secondaryIds: number[];
  rationale: string;
  identityConfirmed: boolean;
  eligibleHigh: boolean;
  conflicts: string[];
  blockers: string[];
  moves: Move[];
  sites: SitePlan[];
  residents: ResidentProfile[];
  disposition?: string | null;
}
export interface Report {
  id: string; batchId: string; status: "planning" | "ready" | "failed" | string; processedGroupCount?: number; error?: string | null; createdAt: string; expiresAt: string; fingerprint: string;
  groups: ReportGroup[];
  backup: Backup;
}
export type BackupStatus = "not_started" | "running" | "verified" | "failed";
export interface Backup { status: BackupStatus | string; detail?: string | null; reference?: string | null; verifiedAt?: string | null }
export type OpStatus = "queued" | "blocked" | "running" | "needs_recovery" | "completed";
export interface RemoteOutcome { siteId: number; remoteUserId: string; status: "pending" | "confirmed" | "failed"; detail: string }
export interface Resolution { identityConfirmed?: boolean; retainPrimaryFields?: string[]; reason: string }
export const CONTACT_FIELDS = ["email", "phone", "address", "unit_number", "sec_first_name", "sec_last_name", "sec_address", "sec_email", "sec_phone", "notes"];
export interface Operation {
  id: string; reportId: string; group: string; status: OpStatus | string; phase?: string | null; error?: string | null;
  backupReference?: string | null; createdAt: string; updatedAt: string; remoteOutcomes: RemoteOutcome[];
  remoteSteps?: { siteId: number; step: "pin" | "nfc" | "plates" | "policies"; phase: "before" | "returned"; at: string }[];
}
export type DispositionAction = "skip" | "not_duplicate" | "review";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    credentials: "include",
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try { const j = await res.json(); if (j?.error) msg = String(j.error); } catch { /* non-json */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}
const post = <T,>(path: string, body: unknown) => req<T>(path, { method: "POST", body: JSON.stringify(body) });

export const dupApi = {
  scan: (onlyIfMissing = false) => post<BatchDetail>("/scan", { onlyIfMissing }),
  listBatches: () => req<{ batches: BatchSummary[] }>("/batches"),
  createBatch: (body: { csv: string } | { useSupplied: true }) => post<BatchDetail>("/batches", body),
  getBatch: (id: string) => req<BatchDetail>(`/batches/${id}`),
  preview: (id: string, body: { primaryIds?: Record<string, number>; resolutions?: Record<string, Resolution> }) => post<Report>(`/batches/${id}/preview`, body),
  getReport: (id: string) => req<Report>(`/reports/${id}`),
  reportCsvUrl: (id: string) => `${BASE}/reports/${id}/csv`,
  review: (id: string) => post<{ reviewToken: string; expiresAt: string }>(`/reports/${id}/review`, { acknowledged: true }),
  disposition: (batchId: string, group: string, action: DispositionAction, reason: string) =>
    post<{ ok: true }>(`/batches/${batchId}/disposition`, { group, action, reason }),
  execute: (id: string, body: { reviewToken: string; group?: string; highOnly?: boolean; idempotencyKey: string }) =>
    post<{ operations: Operation[] }>(`/reports/${id}/execute`, body),
  getOperation: (id: string) => req<Operation>(`/operations/${id}`),
  retry: (id: string) => post<Operation>(`/operations/${id}/retry`, {}),
  audit: (id: string) => req<Record<string, unknown>>(`/operations/${id}/audit`),
  recovery: (id: string, reason: string) => post<Operation>(`/operations/${id}/recovery`, { acknowledged: true, reason }),
  listOperations: (reportId: string) => req<{ operations: Operation[] }>(`/operations?reportId=${encodeURIComponent(reportId)}`),
  startBackup: (id: string) => post<Backup>(`/reports/${id}/backup`, {}),
  getBackup: (id: string) => req<Backup>(`/reports/${id}/backup`),
};

export async function downloadReportCsv(id: string) {
  const res = await fetch(dupApi.reportCsvUrl(id), { credentials: "include" });
  if (!res.ok) throw new Error(`CSV download failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `duplicate-dry-run-${id}.csv`; a.click();
  URL.revokeObjectURL(url);
}

export const TERMINAL = new Set(["completed", "blocked", "needs_recovery"]);
export const RETRYABLE = new Set(["queued", "running", "needs_recovery"]);
// "review" is the default active state (eligible to merge); skip/not_duplicate are decisions.
export const isDecided = (d?: string | null) => !!d && d !== "review";
export const isHigh = (c: string) => c.trim().toUpperCase() === "HIGH";
