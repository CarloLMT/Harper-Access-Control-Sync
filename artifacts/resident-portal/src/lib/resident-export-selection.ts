type SiteLinkedResident = {
  id: number;
  siteAccounts?: Array<{ siteSlug: string; syncStatus: string; unifiUserId: string | null }>;
};

/** The list endpoint returns all matching residents; paging happens after this selection. */
export function residentsForSiteView<T extends SiteLinkedResident>(
  residents: T[] | undefined,
  siteSlug: string | null,
  syncStatus: string,
): T[] | undefined {
  return residents?.filter((resident) => {
    if (!siteSlug) return true;
    const account = resident.siteAccounts?.find((item) => item.siteSlug === siteSlug);
    if (!account?.unifiUserId?.trim()) return false;
    if (syncStatus === "all") return true;
    return syncStatus === "needs_attention"
      ? ["error", "not_synced", "pending"].includes(account.syncStatus)
      : account.syncStatus === syncStatus;
  });
}

export function residentExportBody(residents: SiteLinkedResident[], siteSlug: string | null) {
  return {
    residentIds: residents.map((resident) => resident.id),
    ...(siteSlug ? { siteSlug } : {}),
  };
}