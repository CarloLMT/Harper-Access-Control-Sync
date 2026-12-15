import { eq, and } from "drizzle-orm";
import {
  db,
  residentsTable,
  vehiclesTable,
  credentialsTable,
  residentAccessPoliciesTable,
  accessPoliciesTable,
  unifiSitesTable,
  residentUnifiAccountsTable,
  syncAccountClaimsTable,
  syncCreationAttemptsTable,
} from "@workspace/db";
import { createSiteClient, type UnifiUser } from "./unifi";
import { allocateSyncIdentity } from "./sync-allocation";
import type { IdentityCredentials } from "./sync-credential-identity";
import { normalizeVehiclePlate } from "./vehicle-plate-normalization";
import { readUserPlateInventory } from "./unifi-license-plates";
import { findResidentPlateSyncConflict, IDENTITY_SCAN_PAUSED } from "./sync-engine";
import { findPossibleDuplicates } from "./possible-duplicates";

/**
 * Dry run of the NVR resident sync. Runs the same account-matching decisions
 * as a real sync against live gate READS, but never writes to a gate or to the
 * portal database. The gate client handed to this module exposes read methods
 * only, so a write cannot happen by accident.
 */

const NEW_ACCOUNT = "(new account)";

export type DryRunSiteVerdict = "would_sync" | "would_fail" | "blocked";

export interface DryRunSiteResult {
  siteId: number;
  siteName: string;
  siteSlug: string;
  verdict: DryRunSiteVerdict;
  account: "existing" | "new" | null;
  unifiUserId: string | null;
  actions: string[];
  problems: string[];
  warnings: string[];
  notChecked: string[];
}

export interface DryRunResult {
  residentId: number;
  residentName: string;
  verdict: DryRunSiteVerdict;
  message: string;
  siteResults: DryRunSiteResult[];
}

type ReadOnlyClient = Pick<ReturnType<typeof createSiteClient>,
  "getUser" | "searchUsers" | "listUsersStrict" | "fetchPoliciesStrict" | "getUserAccessPoliciesStrict">;

function readOnlyClient(siteSlug: string, token: string, bridgeHost?: string): ReadOnlyClient {
  const client = createSiteClient(siteSlug, token, bridgeHost);
  return {
    getUser: (id) => client.getUser(id),
    searchUsers: (keyword) => client.searchUsers(keyword),
    listUsersStrict: (onPage) => client.listUsersStrict(onPage),
    fetchPoliciesStrict: () => client.fetchPoliciesStrict(),
    getUserAccessPoliciesStrict: (id) => client.getUserAccessPoliciesStrict(id),
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Strip internal prefixes so staff see the reason, not the error code. */
function friendly(err: unknown): string {
  if (/ERR_NGROK_3200|is offline|ECONNREFUSED|timed out after/i.test(message(err))) {
    return "The gate's connection (bridge) is offline";
  }
  return message(err).replace(/^(IDENTITY_REVIEW_REQUIRED|NEW_ACCOUNT_REVIEW_REQUIRED):\s*/, "");
}

async function previewSite(
  resident: typeof residentsTable.$inferSelect,
  site: typeof unifiSitesTable.$inferSelect,
  vehicles: { licensePlate: string }[],
  creds: { type: string; pinValue: string | null; nfcToken: string | null }[],
  policyRows: { policy: { name: string } }[],
): Promise<DryRunSiteResult> {
  const result: DryRunSiteResult = {
    siteId: site.id, siteName: site.name, siteSlug: site.slug,
    verdict: "would_sync", account: null, unifiUserId: null,
    actions: [], problems: [], warnings: [], notChecked: [],
  };
  const block = (reason: string) => {
    result.verdict = "blocked";
    result.problems.push(reason);
    return result;
  };

  const token = process.env[site.tokenEnvKey];
  if (!token) return block(`Gate connection is not configured for ${site.name}`);
  const client = readOnlyClient(site.slug, token, site.bridgeHost ?? undefined);

  const [existing] = await db.select().from(residentUnifiAccountsTable).where(and(
    eq(residentUnifiAccountsTable.residentId, resident.id),
    eq(residentUnifiAccountsTable.siteId, site.id),
  ));
  const siteAccounts = await db.select().from(residentUnifiAccountsTable)
    .where(eq(residentUnifiAccountsTable.siteId, site.id));
  const localResidents = await db.select().from(residentsTable);
  const claims = await db.select().from(syncAccountClaimsTable).where(eq(syncAccountClaimsTable.siteId, site.id));
  const owners = new Map<string, number[]>();
  for (const account of siteAccounts) if (account.unifiUserId) {
    owners.set(account.unifiUserId, [...(owners.get(account.unifiUserId) ?? []), account.residentId]);
  }
  for (const other of localResidents) if (other.unifiUserId) {
    owners.set(other.unifiUserId, [...new Set([...(owners.get(other.unifiUserId) ?? []), other.id])]);
  }
  for (const claim of claims) {
    owners.set(claim.unifiUserId, [...new Set([...(owners.get(claim.unifiUserId) ?? []), claim.residentId])]);
  }
  const identityCredentials: IdentityCredentials = {
    plates: vehicles.map((v) => v.licensePlate),
    pins: creds.filter((c) => c.type === "pin" && c.pinValue).map((c) => c.pinValue!),
    nfc: creds.filter((c) => c.type === "nfc" && c.nfcToken).map((c) => c.nfcToken!),
  };
  const localCredentials = new Map<number, IdentityCredentials>();
  if (!existing?.unifiUserId) {
    const add = (id: number) => {
      if (!localCredentials.has(id)) localCredentials.set(id, { plates: [], pins: [], nfc: [] });
      return localCredentials.get(id)!;
    };
    for (const vehicle of await db.select().from(vehiclesTable)) add(vehicle.residentId).plates.push(vehicle.licensePlate);
    for (const credential of await db.select().from(credentialsTable)) {
      if (credential.type === "pin" && credential.pinValue) add(credential.residentId).pins.push(credential.pinValue);
      if (credential.type === "nfc" && credential.nfcToken) add(credential.residentId).nfc.push(credential.nfcToken);
    }
  }

  const attempts = await db.select().from(syncCreationAttemptsTable).where(eq(syncCreationAttemptsTable.siteId, site.id));
  const hasStoredLink = Boolean(existing?.unifiUserId || attempts.find((a) => a.residentId === resident.id)?.unifiUserId);
  let existingUser: UnifiUser | null = null;
  let unifiUserId: string;
  try {
    unifiUserId = await allocateSyncIdentity(resident, {
      skipIdentityScan: IDENTITY_SCAN_PAUSED,
      searchUsers: (keyword) => client.searchUsers(keyword),
      credentials: identityCredentials,
      localCredentials,
      storedId: existing?.unifiUserId ?? null,
      owners,
      residents: localResidents,
      attempts,
      getUser: async (id) => {
        const user = await client.getUser(id);
        existingUser = user;
        return user;
      },
      listUsersStrict: async () => {
        // A missing linked account is a review case either way; skip the
        // 10+ minute full gate read a real sync would do before stopping.
        if (hasStoredLink) return [];
        result.notChecked.push("Full gate read (duplicate-account check)");
        return client.listUsersStrict();
      },
      saveAttempt: async () => {},
      finalize: async (id) => {
        if (id === NEW_ACCOUNT) return;
        const legacyOwners = siteAccounts.filter((a) => a.unifiUserId === id && a.residentId !== resident.id);
        const primaryOwners = localResidents.filter((r) => r.unifiUserId === id && r.id !== resident.id);
        const otherClaim = claims.find((c) => c.unifiUserId === id && c.residentId !== resident.id);
        if (legacyOwners.length || primaryOwners.length || otherClaim) {
          throw new Error("IDENTITY_REVIEW_REQUIRED: Console account is linked to another portal profile.");
        }
      },
      sync: async (id, omitEmail) => {
        if (id === null) return NEW_ACCOUNT;
        result.actions.push(omitEmail ? "Update name and phone; keep the shared email in the portal" : "Update name, email and phone on the gate account");
        return id;
      },
    });
  } catch (err) {
    return block(friendly(err));
  }

  if (unifiUserId === NEW_ACCOUNT) {
    result.account = "new";
    result.actions.unshift("Create a new gate account");
    if (IDENTITY_SCAN_PAUSED) {
      const { matches, checkError } = await findPossibleDuplicates(resident, localResidents, (k) => client.searchUsers(k));
      for (const m of matches) {
        result.warnings.push(`Possible duplicate: ${m.source === "gate" ? `${site.name} already has an account` : "portal profile"} "${m.name}" (same ${m.matchedOn.join(" and ")})`);
      }
      if (checkError) result.notChecked.push(`Possible duplicates on ${site.name} (${friendly(checkError)})`);
    }
  } else {
    result.account = "existing";
    result.unifiUserId = unifiUserId;
    result.actions.unshift("Use the existing linked gate account");
  }
  const current = existingUser as UnifiUser | null;

  // License plates
  const plates = [...new Set(vehicles.map((v) => normalizeVehiclePlate(v.licensePlate).licensePlate).filter(Boolean))];
  if (plates.length) {
    let onGate: Set<string> | null = null;
    if (current && Array.isArray((current as { license_plates?: unknown }).license_plates)) {
      try {
        onGate = readUserPlateInventory({ code: "SUCCESS", data: current }, unifiUserId).active;
      } catch {
        onGate = null;
      }
    } else if (current) {
      onGate = new Set();
    }
    for (const plate of plates) {
      result.actions.push(onGate?.has(plate.toUpperCase()) ? `Plate ${plate}: already on the gate` : `Add plate ${plate}`);
    }
  }

  // PIN / NFC
  const pins = creds.filter((c) => c.type === "pin");
  if (pins.some((c) => !c.pinValue)) result.problems.push("A PIN in the portal has no value");
  if (pins.length > 1) result.problems.push("More than one PIN — the gate keeps only one, so the sync would report a failure");
  if (pins.length && pins.every((c) => c.pinValue)) {
    const hasPin = Boolean(current?.pin_code && typeof current.pin_code === "object" && current.pin_code.token);
    result.actions.push(hasPin ? "Set PIN (replaces the PIN already on the gate account)" : "Set PIN");
    result.notChecked.push("Whether the gate refuses the PIN as a duplicate of another gate account");
  }
  for (const nfc of creds.filter((c) => c.type === "nfc")) {
    if (!nfc.nfcToken) result.problems.push("An NFC card in the portal has no token");
    else result.actions.push("Add NFC card");
  }
  if (creds.some((c) => c.type === "mobile_app")) {
    result.problems.push("Mobile app credential cannot be set up by the sync; staff review required");
  }

  // Access policies — read and match by name exactly as the real sync does.
  if (policyRows.length === 0) {
    result.problems.push("No access policies are assigned in the portal");
  } else {
    try {
      const sitePolicies = await client.fetchPoliciesStrict();
      const byName = new Map<string, { id: string; name: string } | null>();
      for (const policy of sitePolicies) {
        const name = policy.name.trim().toLowerCase();
        byName.set(name, byName.has(name) ? null : policy);
      }
      const ambiguous = policyRows.filter((r) => byName.get(r.policy.name.trim().toLowerCase()) === null).map((r) => r.policy.name);
      const matching = policyRows.map((r) => byName.get(r.policy.name.trim().toLowerCase())).filter((p): p is { id: string; name: string } => Boolean(p));
      if (ambiguous.length) {
        result.problems.push(`Access policy names are ambiguous on ${site.name}: ${ambiguous.join(", ")}`);
      } else if (matching.length === 0) {
        result.problems.push(`No assigned access policy exists on ${site.name} (assigned: ${policyRows.map((r) => r.policy.name).join(", ")})`);
      } else {
        let assigned = new Set<string>();
        if (current) {
          try {
            assigned = new Set((await client.getUserAccessPoliciesStrict(unifiUserId)).map((p) => p.id));
          } catch (err) {
            result.notChecked.push(`Current access policies on the gate account (${friendly(err)})`);
          }
        }
        for (const policy of [...new Map(matching.map((p) => [p.id, p])).values()]) {
          result.actions.push(assigned.has(policy.id) ? `Access policy ${policy.name}: already assigned` : `Assign access policy ${policy.name}`);
        }
      }
    } catch (err) {
      result.problems.push(`Could not read access policies from the gate: ${friendly(err)}`);
    }
  }

  if (result.problems.length) result.verdict = "would_fail";
  return result;
}

export async function previewResidentSync(residentId: number, siteIds?: number[]): Promise<DryRunResult | null> {
  const [resident] = await db.select().from(residentsTable).where(eq(residentsTable.id, residentId));
  if (!resident) return null;
  const residentName = `${resident.firstName} ${resident.lastName}`;
  const stop = (msg: string): DryRunResult => ({ residentId, residentName, verdict: "blocked", message: msg, siteResults: [] });

  if (resident.archivedAt) return stop("Resident is archived — a sync would skip them");
  if (resident.residentType === "tenant") {
    if (!resident.leaseExpiresAt) return stop("Tenant lease not approved — approve the tenant registration first");
    if (resident.leaseExpiresAt <= new Date()) return stop(`Tenant lease expired on ${resident.leaseExpiresAt.toISOString().slice(0, 10)}`);
  }
  const plateConflict = await findResidentPlateSyncConflict(residentId);
  if (plateConflict) return stop(`Another resident has the same license plate: ${plateConflict.normalizedPlate}`);

  const activeSites = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.isActive, true));
  const sites = siteIds?.length ? activeSites.filter((s) => siteIds.includes(s.id)) : activeSites;
  if (sites.length === 0) return stop("No active gates to sync to");

  const [vehicles, creds, policyRows] = await Promise.all([
    db.select({ licensePlate: vehiclesTable.licensePlate }).from(vehiclesTable).where(eq(vehiclesTable.residentId, residentId)),
    db.select().from(credentialsTable).where(eq(credentialsTable.residentId, residentId)),
    db.select({ policy: accessPoliciesTable }).from(residentAccessPoliciesTable)
      .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
      .where(eq(residentAccessPoliciesTable.residentId, residentId)),
  ]);

  // Sequential, like the real sync, to avoid flooding the bridges.
  const siteResults: DryRunSiteResult[] = [];
  for (const site of sites) {
    try {
      siteResults.push(await previewSite(resident, site, vehicles, creds, policyRows));
    } catch (err) {
      siteResults.push({
        siteId: site.id, siteName: site.name, siteSlug: site.slug, verdict: "blocked",
        account: null, unifiUserId: null, actions: [], problems: [`Could not read the gate: ${friendly(err)}`], warnings: [], notChecked: [],
      });
    }
  }
  const ok = siteResults.filter((s) => s.verdict === "would_sync").length;
  const verdict: DryRunSiteVerdict = ok === siteResults.length ? "would_sync"
    : siteResults.some((s) => s.verdict === "blocked") ? "blocked" : "would_fail";
  return {
    residentId, residentName, verdict,
    message: ok === siteResults.length
      ? `Would sync to all ${ok} gate(s)`
      : `Would sync to ${ok} of ${siteResults.length} gate(s)`,
    siteResults,
  };
}
