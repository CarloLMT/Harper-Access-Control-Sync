import { runBackgroundOperation } from "./dev-maintenance";
import {
  normalizedImportEmail,
  normalizedImportName,
  resolveUnifiImport,
  type ImportAccountRecord,
  type ImportResidentRecord,
} from "./unifi-import-resolution";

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
): ImportPreviewSiteState<TUser>[] {
  return states.map((state) => {
    const siteResidents = residentsBySiteUser.get(state.siteId);
    return {
      ...state,
      users: state.users.map((user) => {
        const residentId = siteResidents?.get(user.unifiUserId) ?? null;
        return {
          ...user,
          alreadyImported: residentId !== null,
          existingResidentId: residentId,
        };
      }),
    };
  });
}

export function applyImportPreviewMetadata<TUser extends LinkableImportPreviewUser & {
  firstName: string;
  lastName: string;
  email?: string;
}>(
  states: ImportPreviewSiteState<TUser>[],
  residents: ImportResidentRecord[],
  accounts: ImportAccountRecord[],
): ImportPreviewSiteState<TUser & {
  matchStatus: "linked" | "match" | "new" | "review";
  matchReason: string;
  matchedResidentId: number | null;
  matchCandidates: { id: number; name: string; address: string; email: string; archived: boolean }[];
}>[] {
  const residentsById = new Map(residents.map((resident) => [resident.id, resident]));
  const residentsByEmail = new Map<string, ImportResidentRecord[]>();
  const residentsByName = new Map<string, ImportResidentRecord[]>();
  for (const resident of residents) {
    const email = normalizedImportEmail(resident.email);
    const name = normalizedImportName(resident);
    if (email) residentsByEmail.set(email, [...(residentsByEmail.get(email) ?? []), resident]);
    if (name) residentsByName.set(name, [...(residentsByName.get(name) ?? []), resident]);
  }
  const accountsBySource = new Map<string, ImportAccountRecord[]>();
  const accountsByResidentSite = new Map<string, ImportAccountRecord[]>();
  for (const account of accounts) {
    if (account.unifiUserId) {
      const sourceKey = `${account.siteId}\0${account.unifiUserId}`;
      accountsBySource.set(sourceKey, [...(accountsBySource.get(sourceKey) ?? []), account]);
    }
    const ownerKey = `${account.residentId}\0${account.siteId}`;
    accountsByResidentSite.set(ownerKey, [...(accountsByResidentSite.get(ownerKey) ?? []), account]);
  }
  return states.map((state) => ({
    ...state,
    users: state.users.map((user) => {
      const sourceAccounts = accountsBySource.get(`${state.siteId}\0${user.unifiUserId}`) ?? [];
      const candidateResidents = [...new Map([
        ...(residentsByEmail.get(normalizedImportEmail(user.email)) ?? []),
        ...(residentsByName.get(normalizedImportName(user)) ?? []),
        ...sourceAccounts.map((account) => residentsById.get(account.residentId)).filter(Boolean) as ImportResidentRecord[],
      ].map((resident) => [resident.id, resident])).values()];
      const relevantAccounts = [...new Map([
        ...sourceAccounts,
        ...candidateResidents.flatMap((resident) =>
          accountsByResidentSite.get(`${resident.id}\0${state.siteId}`) ?? []),
      ].map((account) => [`${account.residentId}\0${account.siteId}\0${account.unifiUserId}`, account])).values()];
      const resolution = resolveUnifiImport({
        siteId: state.siteId,
        unifiUserId: user.unifiUserId,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
      }, candidateResidents, relevantAccounts);
      return {
        ...user,
        alreadyImported: resolution.status === "linked",
        existingResidentId: resolution.status === "linked" ? resolution.residentId : null,
        matchStatus: resolution.status,
        matchReason: resolution.reason,
        matchedResidentId: resolution.status === "match" || resolution.status === "linked" ? resolution.residentId : null,
        matchCandidates: resolution.candidates.map((resident) => ({
          id: resident.id,
          name: `${resident.firstName} ${resident.lastName}`.trim(),
          address: resident.unitNumber || resident.address || "",
          email: resident.email || "",
          archived: Boolean(resident.archivedAt),
        })),
      };
    }),
  }));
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
        (targets.length !== 1 || !this.job?.states.some((state) => state.siteId === retrySiteId))) {
      throw new Error("No cached scan is available for this active site. Refresh the inventory first.");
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