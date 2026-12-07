import type { UnifiUser } from "./unifi";

/** Re-read a gate after this long, even mid-run, to limit the staleness window. */
export const SYNC_RUN_INVENTORY_TTL_MS = 60 * 60 * 1000;

interface SiteSnapshot {
  users: Map<string, UnifiUser>;
  /** Per-user detail reads (credentials) made against this snapshot. */
  details: Map<string, UnifiUser>;
  readAt: number;
  /** Local claims that existed when the gate was read. */
  claimsAtRead: Set<string>;
}

/**
 * One complete gate inventory shared by every resident in a single bulk run.
 *
 * Duplicate checks still require a complete strict read; this only avoids
 * repeating it for each resident. The snapshot is kept current with every
 * account the run itself creates or updates, and is discarded (forcing a fresh
 * complete read) when:
 *  - it is older than the TTL,
 *  - another sync has claimed a console account that the snapshot lacks, or
 *  - a creation in this run has an uncertain outcome.
 * Accounts added by hand in UniFi during the run are not seen until re-read.
 */
export class SyncRunInventory {
  private readonly sites = new Map<number, SiteSnapshot>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs: number = SYNC_RUN_INVENTORY_TTL_MS,
  ) {}

  has(siteId: number): boolean {
    return this.sites.has(siteId);
  }

  private current(siteId: number, claimedIds: Iterable<string>): SiteSnapshot | null {
    const snapshot = this.sites.get(siteId);
    if (!snapshot) return null;
    if (this.now() - snapshot.readAt > this.ttlMs) {
      this.sites.delete(siteId);
      return null;
    }
    for (const id of claimedIds) {
      if (!snapshot.users.has(id) && !snapshot.claimsAtRead.has(id)) {
        // Another sync linked an account after our read; we cannot know what
        // else changed, so read the gate again.
        this.sites.delete(siteId);
        return null;
      }
    }
    return snapshot;
  }

  /** Complete user list for this site: cached for the run, or read once now. */
  async users(siteId: number, read: () => Promise<UnifiUser[]>, claimedIds: Iterable<string>): Promise<UnifiUser[]> {
    const claims = [...claimedIds];
    const snapshot = this.current(siteId, claims);
    if (snapshot) return [...snapshot.users.values()];
    return this.replace(siteId, await read(), claims);
  }

  /** Store a complete read (also used for forced fresh reads). */
  replace(siteId: number, users: UnifiUser[], claimedIds: Iterable<string>): UnifiUser[] {
    this.sites.set(siteId, {
      users: new Map(users.map((user) => [user.id, user])),
      details: new Map(),
      readAt: this.now(),
      claimsAtRead: new Set(claimedIds),
    });
    return users;
  }

  /** Credential detail for one user, read at most once per snapshot. */
  async detail(siteId: number, userId: string, read: () => Promise<UnifiUser>): Promise<UnifiUser> {
    const snapshot = this.sites.get(siteId);
    const cached = snapshot?.details.get(userId);
    if (cached) return cached;
    const detail = await read();
    // Only cache into the snapshot that was current when the read started.
    if (snapshot && this.sites.get(siteId) === snapshot && detail?.id === userId) snapshot.details.set(userId, detail);
    return detail;
  }

  /** Record an account this run created or updated, from an exact read-back. */
  record(siteId: number, user: UnifiUser): void {
    const snapshot = this.sites.get(siteId);
    if (!snapshot || !user?.id) return;
    snapshot.users.set(user.id, { ...snapshot.users.get(user.id), ...user });
    snapshot.details.set(user.id, user);
  }

  invalidate(siteId: number): void {
    this.sites.delete(siteId);
  }
}
