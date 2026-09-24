export type StoredSiteState = {
  unifiUserId: string | null;
  syncStatus: "not_synced" | "pending" | "synced" | "error";
};

/** Keep the site scope visible in the downloaded filename without allowing path characters. */
export function residentExportFilename(siteSlug?: string): string {
  const scope = siteSlug ? siteSlug.replace(/[^a-zA-Z0-9_-]/g, "-") : "all-sites";
  return `residents-${scope}-${new Date().toISOString().slice(0, 10)}.csv`;
}

/** Quote a CSV cell and neutralize values spreadsheet programs may execute. */
export function csvCell(value: unknown): string {
  let text =
    value instanceof Date
      ? value.toISOString()
      : value === null || value === undefined
        ? ""
        : String(value);
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** This describes stored state only; it deliberately makes no live-access claim. */
export function storedSiteAction(state: StoredSiteState | undefined): string {
  if (!state?.unifiUserId?.trim()) return "Not linked";
  return state.syncStatus === "synced"
    ? "Last sync successful; not live verified"
    : "Needs attention";
}