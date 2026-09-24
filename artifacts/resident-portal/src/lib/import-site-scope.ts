/** Keep potentially cached controller results and staff selections inside the chosen site. */
export function forImportSite<T extends { siteId: number }>(
  entries: readonly T[] | undefined,
  selectedSiteId: number | undefined,
): T[] {
  return selectedSiteId === undefined ? [] :
    (entries ?? []).filter(entry => entry.siteId === selectedSiteId);
}

export function clearImportSiteSelection<T>(): Map<string, T> {
  return new Map<string, T>();
}