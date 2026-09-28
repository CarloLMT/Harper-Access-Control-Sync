import { runBackgroundOperation } from "./dev-maintenance";
import {
  UnifiImportResolutionIndex,
  type ImportAccountRecord,
  type ImportNfcRecord,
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

/** Never expose another site's cached inventory to a selected-site view. */
export function selectedImportPreview<TUser>(
  states: ImportPreviewSiteState<TUser>[] | undefined,
  siteId: number | undefined,
): ImportPreviewSiteState<TUser>[] {
  return siteId === undefined ? [] : (states ?? []).filter((state) => state.siteId === siteId);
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
  nfcTokens?: string[];
}>(
  states: ImportPreviewSiteState<TUser>[],
  residents: ImportResidentRecord[],
  accounts: ImportAccountRecord[],
  credentials: ImportNfcRecord[] = [],
): ImportPreviewSiteState<Omit<TUser, "nfcTokens"> & {
  matchStatus: "linked" | "match" | "new" | "review";
  matchReason: string;
  matchedResidentId: number | null;
  matchCandidates: { id: number; name: string; firstName: string; lastName: string; role: string; address: string; email: string; archived: boolean; bulkNameMatchSafe: boolean }[];
}>[] {
  const index = new UnifiImportResolutionIndex(residents, accounts, credentials);
  const namePart = (value: string) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const fullName = (first: string, last: string) => `${namePart(first)}:${namePart(last)}`;
  const localNameCounts = new Map<string, number>();
  for (const resident of residents) {
    const name = fullName(resident.firstName, resident.lastName);
    localNameCounts.set(name, (localNameCounts.get(name) ?? 0) + 1);
  }
  const siteAccounts = new Map<string, Set<string>>();
  for (const account of accounts) {
    const key = `${account.residentId}:${account.siteId}`;
    if (!siteAccounts.has(key)) siteAccounts.set(key, new Set());
    if (account.unifiUserId) siteAccounts.get(key)!.add(account.unifiUserId);
  }
  return states.map((state) => ({
    ...state,
    users: state.users.map((user) => {
      const resolution = index.resolve({
        siteId: state.siteId,
        unifiUserId: user.unifiUserId,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        nfcTokens: user.nfcTokens,
      });
      // NFC identity evidence stays server-owned. The separate admin-only
      // export inventory is for CSV inspection, never for import matching.
      const { nfcTokens: _privateTokens, ...publicUser } = user;
      return {
        ...publicUser,
        alreadyImported: resolution.status === "linked",
        existingResidentId: resolution.status === "linked" ? resolution.residentId : null,
        matchStatus: resolution.status,
        matchReason: resolution.reason,
        matchedResidentId: resolution.status === "match" || resolution.status === "linked" ? resolution.residentId : null,
        matchCandidates: resolution.candidates.map((resident) => ({
          id: resident.id,
          name: `${resident.firstName} ${resident.lastName}`.trim(),
          firstName: resident.firstName,
          lastName: resident.lastName,
          role: resident.role ?? "resident",
          address: resident.unitNumber || resident.address || "",
          email: resident.email || "",
          archived: Boolean(resident.archivedAt),
          // A name is never identity evidence. This flag only vetoes unsafe
          // bulk proposals; the staff selection is revalidated at commit.
          bulkNameMatchSafe: resolution.status === "review"
            && (resident.role ?? "resident") === "resident"
            && !resident.archivedAt
            && !!namePart(user.firstName) && !!namePart(user.lastName)
            && fullName(user.firstName, user.lastName) === fullName(resident.firstName, resident.lastName)
            && localNameCounts.get(fullName(resident.firstName, resident.lastName)) === 1
            && !(user.email?.trim() && resident.email?.trim()
              && user.email.trim().toLocaleLowerCase() !== resident.email.trim().toLocaleLowerCase())
            && [...(siteAccounts.get(`${resident.id}:${state.siteId}`) ?? [])]
              .every((id) => id === user.unifiUserId)
            && index.resolve({
              siteId: state.siteId, unifiUserId: user.unifiUserId,
              firstName: user.firstName, lastName: user.lastName,
              email: user.email, nfcTokens: user.nfcTokens,
              existingResidentId: resident.id,
            }).status === "match",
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