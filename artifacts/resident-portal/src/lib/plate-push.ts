// Admin-only plate push. Cohort identities are private; rows are current database records.
export interface PlateRow {
  rowKey: string;
  residentId: number;
  siteLabel: "East" | "West";
  currentName: string | null;
  currentPlates: string[];
  archived: boolean;
  siteId: number | null;
  siteSlug: string | null;
  siteName: string | null;
  mappedUserId: string | null;
  eligible: boolean;
  blockedReasons: string[];
}
export interface PlateList {
  cohort: { requested: number; verified: number; unresolved: number; matched: number; missing: number; mismatched: number; referenceRows?: number };
  rows: PlateRow[];
  checkedAt: string;
}
export interface PlatePreview {
  executableKeys: string[];
  previewToken: string;
  expiresAt: string;
  rows: PlateRow[];
  eligibleCount: number;
  blockedCount: number;
  gateCounts: Record<string, number>;
}
export interface PlateRun {
  id: string;
  status: "running" | "completed" | "cancelled" | "failed" | "interrupted";
  startedAt: string;
  finishedAt: string | null;
  total: number;
  completed: number;
  added: number;
  alreadyPresent: number;
  failed: number;
  cancelRequested: boolean;
  results: Array<{ rowKey: string; residentId: number; siteLabel: string; status: "pending" | "running" | "succeeded" | "failed" | "cancelled"; added: number; alreadyPresent: number; error: string | null }>;
}
export async function plateRequest<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  const response = await fetch(`${base}/api/plate-push${path}`, {
    credentials: "include", signal,
    ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `Plate Push request failed (${response.status}).`);
  if (!data) throw new Error("Plate Push returned an empty response.");
  return data as T;
}

export function filterPlateRows(rows: PlateRow[], site: string, search: string) {
  const query = search.trim().toLowerCase();
  return rows.filter(row => (site === "all" || row.siteLabel === site)
    && (!query || [row.residentId, row.currentName, ...row.currentPlates].join(" ").toLowerCase().includes(query)));
}
export function paginatePlateRows(rows: PlateRow[], page: number, size: number | "all") {
  const pageSize = size === "all" ? Math.max(1, rows.length) : size;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.max(0, Math.min(page, pageCount - 1));
  const start = currentPage * pageSize;
  return { rows: rows.slice(start, start + pageSize), pageCount, currentPage,
    first: rows.length ? start + 1 : 0, last: Math.min(start + pageSize, rows.length) };
}
export function allFilteredPlateKeys(rows: PlateRow[]) {
  return new Set(rows.map(row => row.rowKey));
}

export function failedPlateRowKeys(run: PlateRun): string[] {
  if (run.status === "running") return [];
  return [...new Set(run.results.filter(row => row.status === "failed").map(row => row.rowKey))];
}

export function exportPlateRows(rows: PlateRow[]) {
  const fields = ["residentId", "siteLabel", "currentName", "currentPlates", "eligible", "blockedReasons"] as const;
  // Prevent spreadsheet formula execution in current-record exports.
  const cell = (value: unknown) => {
    const text = Array.isArray(value) ? value.join(" | ") : String(value ?? "");
    return `"${(/^[=+\-@\t\r]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`;
  };
  const csv = [fields.join(","), ...rows.map(row => fields.map(key => cell(row[key])).join(","))].join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "plate-push-filtered-site-records.csv";
  link.click();
  URL.revokeObjectURL(url);
}