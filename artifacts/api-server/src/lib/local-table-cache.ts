/**
 * Exact-freshness cache for whole-table reads used by the sync engine.
 *
 * Every resident-to-gate sync used to download the full residents table (and,
 * for unlinked residents, every vehicle and credential) to build ownership
 * maps. Those tables rarely change during a run, but they were transferred and
 * parsed again for every resident on every gate.
 *
 * This cache asks Postgres for a fingerprint of the table first: an md5 over
 * every column of every row, computed on the database server. Only 1 short row
 * crosses the network. When the fingerprint matches the cached copy the cached
 * rows are returned; any insert, update or delete by anyone (this app, another
 * worker, raw SQL, a manual edit) changes the fingerprint and forces a full
 * re-read. So callers see exactly what a fresh `SELECT *` would have shown at
 * the time of the check, without paying for it when nothing changed.
 */
export type Fingerprint = () => Promise<string>;

export class LocalTableCache<T> {
  private cached: { fingerprint: string; value: T } | null = null;
  private inflight: { fingerprint: string; promise: Promise<T> } | null = null;

  constructor(
    private readonly fingerprint: Fingerprint,
    private readonly load: () => Promise<T>,
  ) {}

  async get(): Promise<T> {
    const fingerprint = await this.fingerprint();
    if (this.cached?.fingerprint === fingerprint) return this.cached.value;
    // Parallel gate syncs ask at the same moment; share one read.
    if (this.inflight?.fingerprint === fingerprint) return this.inflight.promise;
    const promise = this.load().then((value) => {
      // The fingerprint was taken before the read, so the stored rows are at
      // least that new. A write in between only causes one extra re-read later.
      this.cached = { fingerprint, value };
      return value;
    });
    this.inflight = { fingerprint, promise };
    try {
      return await promise;
    } finally {
      if (this.inflight?.promise === promise) this.inflight = null;
    }
  }

  clear(): void {
    this.cached = null;
    this.inflight = null;
  }
}
