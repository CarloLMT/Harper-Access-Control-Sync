import { runBackgroundOperation } from "./dev-maintenance";

export interface ImportPreviewSiteState<TUser> {
  siteId: number;
  siteName: string;
  siteSlug: string;
  users: TUser[];
  error: string | null;
  loading: boolean;
  queued: boolean;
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
}

/**
 * A process-local singleflight for the expensive, read-only controller scan.
 * It intentionally exposes snapshots rather than its completion promise so HTTP
 * callers never remain attached to a multi-minute controller request.
 */
export class ImportPreviewJobCache<TSite extends ImportPreviewSite, TUser> {
  private job?: PreviewJob<TUser>;

  get(refresh = false): ImportPreviewSiteState<TUser>[] | undefined {
    if (!this.job) return undefined;
    if (this.job.active) return this.snapshot();
    // Keep the last snapshot until an explicit refresh or process restart.
    // Merely viewing the page must never trigger controller traffic.
    return refresh ? undefined : this.snapshot();
  }

  start(sites: TSite[], scanner: Scanner<TSite, TUser>, retrySiteId?: number): ImportPreviewSiteState<TUser>[] {
    if (this.job?.active) return this.snapshot();

    const targets = retrySiteId === undefined ? sites : sites.filter((site) => site.id === retrySiteId);
    if (retrySiteId !== undefined &&
        (targets.length !== 1 || !this.job?.states.some((state) => state.siteId === retrySiteId && state.error))) {
      throw new Error("No failed scan is available for this active site. Refresh the inventory first.");
    }
    const freshStates = targets.map((site) => ({
      siteId: site.id,
      siteName: site.name,
      siteSlug: site.slug,
      users: [] as TUser[],
      error: null,
      loading: true,
      queued: true,
      progressCount: 0,
    }));
    const job: PreviewJob<TUser> = {
      active: true,
      states: retrySiteId === undefined ? freshStates : this.snapshot().map((state) =>
        state.siteId === retrySiteId ? freshStates[0] : state),
    };
    this.job = job;

    void runBackgroundOperation("import preview scanner", async () => {
      for (const site of targets) {
        const index = job.states.findIndex((state) => state.siteId === site.id);
        job.states[index].queued = false;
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
      }
    }).finally(() => {
      if (this.job === job) {
        job.active = false;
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