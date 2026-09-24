// The list is loaded for thousands of residents at once. Keep full stored errors
// on the detail endpoint, but send only a readable preview in list responses.
export const LIST_SYNC_ERROR_LIMIT = 240;

export function listSyncError(error: string | null): string | null {
  if (!error || error.length <= LIST_SYNC_ERROR_LIMIT) return error;
  return `${error.slice(0, LIST_SYNC_ERROR_LIMIT)}…`;
}

type Site = { id: number; slug: string; name: string };
type Account = {
  residentId: number;
  siteId: number;
  unifiUserId: string | null;
  syncStatus: string;
  syncError: string | null;
  syncedAt: Date | null;
};

export function listSiteAccounts<T extends { id: number; syncError: string | null }>(
  residents: T[],
  sites: Site[],
  accounts: Account[],
) {
  const byResident = new Map<number, Map<number, Account>>();
  for (const account of accounts) {
    let bySite = byResident.get(account.residentId);
    if (!bySite) {
      bySite = new Map();
      byResident.set(account.residentId, bySite);
    }
    bySite.set(account.siteId, account);
  }
  return residents.map((resident) => ({
    ...resident,
    syncError: listSyncError(resident.syncError),
    siteAccounts: sites.map((site) => {
      const account = byResident.get(resident.id)?.get(site.id);
      return {
        siteId: site.id,
        siteSlug: site.slug,
        siteName: site.name,
        unifiUserId: account?.unifiUserId ?? null,
        syncStatus: account?.syncStatus ?? "not_synced",
        syncError: listSyncError(account?.syncError ?? null),
        syncedAt: account?.syncedAt ?? null,
      };
    }),
  }));
}