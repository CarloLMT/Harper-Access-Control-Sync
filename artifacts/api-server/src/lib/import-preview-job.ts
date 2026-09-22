import { runBackgroundOperation } from "./dev-maintenance";

export interface ImportPreviewSiteState<TUser> {
  siteId: number;
  siteName: string;
  siteSlug: string;
  users: TUser[];
  error: string | null;
  loading: boolean;
  progressCount: number;
}

export interface ImportPreviewSite {
  id: number;
  name: string;
  slug: string;
}

export interface LinkableImportPreviewUser {
  unifiUserId: string;
  alreadyImported: boolean;
  existingResidentId: number | null;
}

/**
 * Re-applies local linkage data to a cached controller inventory. Controller
 * users are expensive to fetch, but these flags must always reflect the current
 * database after an import completes.
 */
export function applyImportPreviewLinks<TUser extends LinkableImportPreviewUser>(
  states: ImportPreviewSiteState<TUser>[],
  residentsBySiteUser: Map<number, Map<string, number>>,
  legacyLinked: Set<string>,
): ImportPreviewSiteState<TUser>[] {
  return states.map((state) => {
    const siteResidents = residentsBySiteUser.get(state.siteId);
    return {
      ...state,
      users: state.users.map((user) => {
        const residentId = siteResidents?.get(user.unifiUserId) ?? null;
        return {
          ...user,
          alreadyImported: residentId !== null || legacyLinked.has(user.unifiUserId),
          existingResidentId: residentId,
        };
      }),
    };
  });
}

type Scanner<TSite extends ImportPreviewSite, TUser> = (
  site: TSite,
  onProgress: (count: number) => void,
) => Promise<TUser[]>;

interface PreviewJob<TUser> {
  states: ImportPreviewSiteState<TUser>[];
  active: boolean;
  completedAt?: number;
}

/**
 * A process-local singleflight for the expensive, read-only controller scan.
 * It intentionally exposes snapshots rather than its completion promise so HTTP
 * callers never remain attached to a multi-minute controller request.
 */
export class ImportPreviewJobCache<TSite extends ImportPreviewSite, TUser> {
  private job?: PreviewJob<TUser>;

  constructor(
    private readonly successfulCacheMs = 5 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  get(refresh = false): ImportPreviewSiteState<TUser>[] | undefined {
    if (!this.job) return undefined;
    if (this.job.active) return this.snapshot();
    if (!refresh && this.job.completedAt !== undefined &&
        this.now() - this.job.completedAt <= this.successfulCacheMs) {
      return this.snapshot();
    }
    return undefined;
  }

  start(sites: TSite[], scanner: Scanner<TSite, TUser>): ImportPreviewSiteState<TUser>[] {
    if (this.job?.active) return this.snapshot();

    const job: PreviewJob<TUser> = {
      active: true,
      states: sites.map((site) => ({
        siteId: site.id,
        siteName: site.name,
        siteSlug: site.slug,
        users: [],
        error: null,
        loading: true,
        progressCount: 0,
      })),
    };
    this.job = job;

    void runBackgroundOperation("import preview scanner", () => Promise.all(sites.map(async (site, index) => {
      try {
        const users = await scanner(site, (count) => {
          if (this.job === job) job.states[index].progressCount = count;
        });
        if (this.job === job) {
          job.states[index].users = users;
          job.states[index].progressCount = users.length;
        }
      } catch (error) {
        if (this.job === job) {
          // Strict scans are all-or-nothing: never expose a partial inventory.
          job.states[index].users = [];
          job.states[index].error = error instanceof Error ? error.message : String(error);
        }
      } finally {
        if (this.job === job) job.states[index].loading = false;
      }
    }))).finally(() => {
      if (this.job === job) {
        job.active = false;
        job.completedAt = this.now();
      }
    });

    return this.snapshot();
  }

  private snapshot(): ImportPreviewSiteState<TUser>[] {
    return (this.job?.states ?? []).map((state) => ({
      ...state,
      users: [...state.users],
    }));
  }
}