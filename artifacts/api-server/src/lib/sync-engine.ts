import { eq, and, sql } from "drizzle-orm";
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
import { createSiteClient, isRealEmail } from "./unifi";
import { logActivity } from "./activity";
import { logger as rootLogger } from "./logger";
import { resolveSyncOperationResult } from "./sync-operation-result";
import { allocateSyncIdentity } from "./sync-allocation";
import { findPossibleDuplicates, logPossibleDuplicates } from "./possible-duplicates";
import { syncIdentityContacts } from "./sync-identity";
import type { IdentityCredentials } from "./sync-credential-identity";
import { withSyncSiteLock } from "./sync-site-lock";
import { confirmsExpectedPinToken, confirmsExpectedNfcToken } from "./unifi-credential-guards";
import { assertResidentNotMergeLocked } from "./duplicate-guards";
import {
  findVehiclePlateConflicts,
  normalizeVehiclePlate,
  VehiclePlateConflictError,
} from "./vehicle-plate-normalization";
import type { Logger } from "pino";
import type { SyncRunInventory } from "./sync-run-inventory";
import { LocalTableCache } from "./local-table-cache";

export interface SiteSyncOutcome {
  siteId: number;
  siteName: string;
  siteSlug: string;
  success: boolean;
  unifiUserId: string | null;
  message: string;
}

export interface ResidentSyncResult {
  success: boolean;
  residentId: number;
  unifiUserId: string | null;
  message: string;
  syncedAt: Date;
  siteResults: SiteSyncOutcome[];
}

/**
 * Optional progress observer for callers that need to report the actual
 * per-console operation.  This is deliberately separate from the returned
 * result: a site can finish successfully while another site (or the global
 * resident status) fails.
 */
export interface SyncResidentObserver {
  onSiteStart?: (event: {
    residentId: number;
    residentName: string;
    siteId: number;
    siteName: string;
    siteSlug: string;
  }) => void | Promise<void>;
  onSiteComplete?: (event: {
    residentId: number;
    residentName: string;
    outcome: SiteSyncOutcome;
  }) => void | Promise<void>;
}

export async function findResidentPlateSyncConflict(
  residentId: number,
): Promise<VehiclePlateConflictError | null> {
  try {
    await db.transaction(async (tx) => {
      const residentVehicles = await tx
        .select({ id: vehiclesTable.id, licensePlate: vehiclesTable.licensePlate })
        .from(vehiclesTable)
        .where(eq(vehiclesTable.residentId, residentId));

      const sortedVehicles = residentVehicles
        .map((vehicle) => ({
          ...vehicle,
          normalizedPlate: normalizeVehiclePlate(vehicle.licensePlate).licensePlate,
        }))
        .filter((vehicle) => vehicle.normalizedPlate.length > 0)
        .sort((a, b) => a.normalizedPlate.localeCompare(b.normalizedPlate));

      const normalizedPlates = [...new Set(
        sortedVehicles.map((vehicle) => vehicle.normalizedPlate),
      )];
      for (const normalizedPlate of normalizedPlates) {
        const conflicts = (await findVehiclePlateConflicts(tx, normalizedPlate))
          .filter((conflict) => conflict.residentId !== residentId);
        if (conflicts.length > 0) {
          throw new VehiclePlateConflictError(normalizedPlate, conflicts);
        }
      }
    });
    return null;
  } catch (error) {
    if (error instanceof VehiclePlateConflictError) return error;
    throw error;
  }
}

// ─── Whole-table reads shared across residents and gates ─────────────────────
// See local-table-cache.ts: each read first compares a server-side md5 of the
// whole table, so results are exactly as fresh as a direct SELECT.

function tableFingerprint(table: "residents" | "vehicles" | "credentials") {
  const query = {
    residents: sql`SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text, ',' ORDER BY t.id)), '') AS fp FROM residents t`,
    vehicles: sql`SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text, ',' ORDER BY t.id)), '') AS fp FROM vehicles t`,
    credentials: sql`SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text, ',' ORDER BY t.id)), '') AS fp FROM credentials t`,
  }[table];
  return async () => {
    const result = await db.execute(query);
    const fp = (result.rows[0] as { fp?: unknown } | undefined)?.fp;
    if (typeof fp !== "string") throw new Error(`Could not fingerprint ${table} table`);
    return fp;
  };
}

const allResidentsCache = new LocalTableCache(tableFingerprint("residents"), () => db.select().from(residentsTable));
const allVehiclesCache = new LocalTableCache(tableFingerprint("vehicles"), () => db.select().from(vehiclesTable));
const allCredentialsCache = new LocalTableCache(tableFingerprint("credentials"), () => db.select().from(credentialsTable));

// ─── Upsert a per-site account row ───────────────────────────────────────────

async function upsertAccountRow(
  residentId: number,
  siteId: number,
  unifiUserId: string | null,
  status: "synced" | "error" | "not_synced" | "pending",
  syncError: string | null,
  syncedAt?: Date,
  executor: Pick<typeof db, "select" | "update" | "insert" | "execute"> = db,
) {
  await assertResidentNotMergeLocked(executor, residentId);
  const [existing] = await executor
    .select({ id: residentUnifiAccountsTable.id })
    .from(residentUnifiAccountsTable)
    .where(
      and(
        eq(residentUnifiAccountsTable.residentId, residentId),
        eq(residentUnifiAccountsTable.siteId, siteId),
      ),
    );

  if (existing) {
    await executor
      .update(residentUnifiAccountsTable)
      .set({
        ...(unifiUserId !== null ? { unifiUserId } : {}),
        syncStatus: status,
        syncError,
        ...(syncedAt ? { syncedAt } : {}),
      })
      .where(eq(residentUnifiAccountsTable.id, existing.id));
  } else {
    await executor.insert(residentUnifiAccountsTable).values({
      residentId,
      siteId,
      ...(unifiUserId !== null ? { unifiUserId } : {}),
      syncStatus: status,
      syncError,
      ...(syncedAt ? { syncedAt } : {}),
    });
  }
}

// ─── Single-site sync (called in parallel via Promise.allSettled) ─────────────

type SiteRow = typeof unifiSitesTable.$inferSelect;
type ResidentRow = typeof residentsTable.$inferSelect;

/**
 * Paused at staff request (2026-12-12): reading a full gate (about 3,900
 * users, 10-13 minutes) before every new account made single syncs too slow.
 * New residents are created without the name/email duplicate check; shared
 * plate/NFC checks still apply. UniFi enforces PIN uniqueness on assignment.
 */
export const IDENTITY_SCAN_PAUSED = true;

const ASSIGN_GROUPS = process.env.UNIFI_ASSIGN_GROUPS === "true";

/**
 * How many gates one resident syncs to at the same time. Each gate is a
 * separate NVR with its own lock, so they do not compete with each other;
 * the cap only bounds database connections (one lock session per gate).
 * 1 restores the old one-gate-at-a-time behaviour.
 */
function siteConcurrency(): number {
  const value = Number(process.env.SYNC_SITE_CONCURRENCY);
  return Number.isInteger(value) && value >= 1 ? value : 4;
}

/** Run `task` over `items` with at most `limit` in flight; results keep input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker));
  return results;
}

const POLICY_SYNC_ATTEMPTS = 3;
const POLICY_RETRY_DELAY_MS = 750;

function isRetryablePolicyHttpError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /→ (408|429|5\d\d):/i.test(message);
}

async function retryPolicyHttpOperation<T>(
  operationName: string,
  operation: () => Promise<T>,
  siteSlug: string,
  log: Logger,
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= POLICY_SYNC_ATTEMPTS; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt < POLICY_SYNC_ATTEMPTS && isRetryablePolicyHttpError(err)) {
        log.warn(
          { site: siteSlug, operation: operationName, attempt, err },
          "Access policy operation failed — retrying",
        );
        await new Promise((resolve) => setTimeout(resolve, POLICY_RETRY_DELAY_MS * attempt));
      } else {
        throw err;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`${operationName} failed after ${POLICY_SYNC_ATTEMPTS} attempts`);
}

export async function syncAndVerifyAccessPolicies(
  client: ReturnType<typeof createSiteClient>,
  unifiUserId: string,
  site: SiteRow,
  policyRows: { policy: { name: string; unifiPolicyId: string | null } }[],
  log: Logger,
): Promise<void> {
  if (policyRows.length === 0) {
    throw new Error("No access policies are assigned locally");
  }

  const sitePolicies = await retryPolicyHttpOperation(
    "fetch site access policies",
    () => client.fetchPoliciesStrict({ cached: true }),
    site.slug,
    log,
  );
  const sitePolicyByName = new Map<string, typeof sitePolicies[number] | null>();
  for (const policy of sitePolicies) {
    const name = policy.name.trim().toLowerCase();
    sitePolicyByName.set(name, sitePolicyByName.has(name) ? null : policy);
  }
  // Local assignments span multiple controllers. Absence on this controller is
  // expected for another site's policy; a duplicate name here is not safe.
  const ambiguousNames = policyRows
    .filter((row) => sitePolicyByName.get(row.policy.name.trim().toLowerCase()) === null)
    .map((row) => row.policy.name);
  if (ambiguousNames.length) {
    throw new Error(`Access policy names are ambiguous on ${site.name}: ${ambiguousNames.join(", ")}`);
  }
  const matchingPolicies = [
    ...new Map(
      policyRows
        .map((row) => {
          const policy = sitePolicyByName.get(row.policy.name.trim().toLowerCase());
          return policy ? [policy.id, policy] as const : null;
        })
        .filter((entry): entry is readonly [string, { id: string; name: string }] => entry !== null),
    ).values(),
  ];

  if (matchingPolicies.length === 0) {
    const assignedNames = policyRows.map((row) => row.policy.name).join(", ");
    throw new Error(
      `No locally assigned access policy matched a policy on ${site.name}. Assigned locally: ${assignedNames}`,
    );
  }

  const expectedPolicyIds = matchingPolicies.map((policy) => policy.id);
  await retryPolicyHttpOperation(
    "assign access policies",
    () => client.assignPoliciesToUser(unifiUserId, expectedPolicyIds),
    site.slug,
    log,
  );

  let missingPolicies = matchingPolicies;
  for (let attempt = 1; attempt <= POLICY_SYNC_ATTEMPTS; attempt++) {
    let assignedPolicies;
    try {
      assignedPolicies = await client.getUserAccessPoliciesStrict(unifiUserId);
    } catch (err) {
      if (attempt < POLICY_SYNC_ATTEMPTS && isRetryablePolicyHttpError(err)) {
        log.warn(
          { site: site.slug, operation: "verify assigned access policies", attempt, err },
          "Access policy verification failed — retrying",
        );
        await new Promise((resolve) => setTimeout(resolve, POLICY_RETRY_DELAY_MS * attempt));
        continue;
      }
      throw err;
    }
    const assignedPolicyIds = new Set(assignedPolicies.map((policy) => policy.id).filter(Boolean));
    missingPolicies = matchingPolicies.filter(
      (policy) => !assignedPolicyIds.has(policy.id),
    );

    if (missingPolicies.length === 0) break;
    if (attempt < POLICY_SYNC_ATTEMPTS) {
      log.warn(
        {
          site: site.slug,
          unifiUserId,
          attempt,
          missingPolicyIds: missingPolicies.map((policy) => policy.id),
        },
        "Access policy assignment not visible yet — retrying verification",
      );
      await new Promise((resolve) => setTimeout(resolve, POLICY_RETRY_DELAY_MS * attempt));
    }
  }

  if (missingPolicies.length > 0) {
    throw new Error(
      `UniFi did not confirm access policies: ${missingPolicies.map((policy) => policy.name).join(", ")}`,
    );
  }

  log.info(
    { site: site.slug, unifiUserId, policyIds: expectedPolicyIds },
    "Access policies assigned and verified",
  );
}

/**
 * East and West Gate return a salted one-way hash instead of the PIN, so the
 * read-back can never show the plain value. Accept the PIN only when this same
 * sync wrote it to this exact user and the controller answered SUCCESS, the
 * resident has exactly one PIN (so no later write could have replaced it), and
 * the read-back shows a PIN is now set on that user.
 */
export function confirmsAcceptedHashedPin(
  user: unknown,
  unifiUserId: string,
  pin: string | null,
  acceptedPins: Set<string>,
  creds: { type: string }[],
): boolean {
  if (!pin || !acceptedPins.has(pin) || creds.filter((c) => c.type === "pin").length !== 1) return false;
  const current = user as { id?: unknown; pin_code?: { token?: unknown } | null } | null;
  const token = current?.pin_code?.token;
  return current?.id === unifiUserId && typeof token === "string" && /^[0-9a-f]{64}$/i.test(token);
}

async function syncResidentToSite(
  resident: ResidentRow,
  site: SiteRow,
  vehicles: { licensePlate: string; rfidTag: string | null }[],
  creds: { type: string; pinValue: string | null; nfcToken: string | null }[],
  policyRows: { policy: { name: string; unifiPolicyId: string | null } }[],
  log: Logger,
  assertHeld: () => Promise<void>,
  runInventory?: SyncRunInventory,
): Promise<SiteSyncOutcome> {
  const state = { creationStarted: false };
  const outcome = await syncResidentToSiteOnce(resident, site, vehicles, creds, policyRows, log, assertHeld, runInventory, state);
  // Keep the run's shared gate snapshot in step with what this resident changed.
  if (runInventory?.has(site.id)) {
    const token = process.env[site.tokenEnvKey];
    if (outcome.unifiUserId && token) {
      try {
        const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined, assertHeld);
        const current = await client.getUser(outcome.unifiUserId);
        if (current?.id !== outcome.unifiUserId) throw new Error("Malformed read-back");
        runInventory.record(site.id, current);
      } catch (err) {
        log.warn({ site: site.slug, err }, "Could not refresh shared gate snapshot; next resident re-reads the gate");
        runInventory.invalidate(site.id);
      }
    } else if (state.creationStarted || outcome.unifiUserId) {
      // Creation outcome unknown: the snapshot may be missing an account.
      runInventory.invalidate(site.id);
    }
  }
  return outcome;
}

async function syncResidentToSiteOnce(
  resident: ResidentRow,
  site: SiteRow,
  vehicles: { licensePlate: string; rfidTag: string | null }[],
  creds: { type: string; pinValue: string | null; nfcToken: string | null }[],
  policyRows: { policy: { name: string; unifiPolicyId: string | null } }[],
  log: Logger,
  assertHeld: () => Promise<void>,
  runInventory: SyncRunInventory | undefined,
  state: { creationStarted: boolean },
): Promise<SiteSyncOutcome> {
  const token = process.env[site.tokenEnvKey];

  if (!token) {
    const errorMsg = `API token not configured (env: ${site.tokenEnvKey})`;
    await upsertAccountRow(resident.id, site.id, null, "error", errorMsg);
    return { siteId: site.id, siteName: site.name, siteSlug: site.slug, success: false, unifiUserId: null, message: errorMsg };
  }

  const rawClient = createSiteClient(site.slug, token, site.bridgeHost ?? undefined, assertHeld);
  // Fence every controller operation, including nested syncResident calls.
  const client = new Proxy(rawClient, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        await assertHeld();
        const result = await value.apply(receiver, args);
        await assertHeld();
        return result;
      };
    },
  });

  // Look up existing per-site account (never fall back to resident.unifiUserId — that's legacy)
  const [existing] = await db
    .select()
    .from(residentUnifiAccountsTable)
    .where(
      and(
        eq(residentUnifiAccountsTable.residentId, resident.id),
        eq(residentUnifiAccountsTable.siteId, site.id),
      ),
    );

  // Group name is derived from the resident's role.
  // The firmware requires a raw JSON array body for POST /user_groups/{id}/users —
  // confirmed working after exhaustive format testing. Object-wrapped formats
  // (user_ids, id, ids, etc.) all return CODE_PARAMS_INVALID.
  const ROLE_TO_GROUP: Record<string, string> = {
    resident: "Residents",
    staff: "Staff",
  };
  const targetGroupName = ROLE_TO_GROUP[resident.role] ?? null;
  if (targetGroupName === null && resident.role !== "vendor" && resident.role !== "guest") {
    log.warn({ site: site.slug, role: resident.role }, "No UniFi group mapping for resident role — skipping group assignment");
  }

  try {
    // Exact links need only an exact user GET. Unlinked/missing links require
    // the complete inventory; never multiply a full-gate scan by every linked
    // resident in a bulk push.
    await assertResidentNotMergeLocked(db, resident.id);
    const siteAccounts = await db.select().from(residentUnifiAccountsTable)
      .where(eq(residentUnifiAccountsTable.siteId, site.id));
    const owners = new Map<string, number[]>();
    // Shared, read-only: never mutate these cached arrays.
    const localResidents = await allResidentsCache.get();
    for (const account of siteAccounts) if (account.unifiUserId) {
      owners.set(account.unifiUserId, [...(owners.get(account.unifiUserId) ?? []), account.residentId]);
    }
    for (const other of localResidents) if (other.unifiUserId) {
      owners.set(other.unifiUserId, [...new Set([...(owners.get(other.unifiUserId) ?? []), other.id])]);
    }
    const claims = await db.select().from(syncAccountClaimsTable).where(eq(syncAccountClaimsTable.siteId, site.id));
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
      // Includes archived profiles: their claims are not free credentials.
      for (const vehicle of await allVehiclesCache.get()) add(vehicle.residentId).plates.push(vehicle.licensePlate);
      for (const credential of await allCredentialsCache.get()) {
        if (credential.type === "pin" && credential.pinValue) add(credential.residentId).pins.push(credential.pinValue);
        if (credential.type === "nfc" && credential.nfcToken) add(credential.residentId).nfc.push(credential.nfcToken);
      }
    }
    let omittedEmail = false;
    const unifiUserId = await allocateSyncIdentity(resident, {
      skipIdentityScan: IDENTITY_SCAN_PAUSED,
      searchUsers: (keyword) => client.searchUsers(keyword),
      credentials: identityCredentials,
      localCredentials,
      storedId: existing?.unifiUserId ?? null,
      owners,
      residents: localResidents,
      attempts: await db.select().from(syncCreationAttemptsTable).where(eq(syncCreationAttemptsTable.siteId, site.id)),
      getUser: (id) => client.getUser(id),
      listUsersStrict: async (options) => {
        const claimedIds = claims.map((claim) => claim.unifiUserId);
        if (!runInventory) return client.listUsersStrict();
        if (options?.fresh) return runInventory.replace(site.id, await client.listUsersStrict(), claimedIds);
        return runInventory.users(site.id, () => client.listUsersStrict(), claimedIds);
      },
      saveAttempt: async (attempt) => {
        state.creationStarted = true;
        await assertHeld();
        await db.insert(syncCreationAttemptsTable).values({ ...attempt, siteId: site.id })
          .onConflictDoUpdate({
            target: [syncCreationAttemptsTable.siteId, syncCreationAttemptsTable.residentId],
            set: { ...attempt, updatedAt: new Date() },
          });
      },
      finalize: async (id, attempt) => {
        await assertHeld();
        await db.transaction(async (tx) => {
          await assertResidentNotMergeLocked(tx, resident.id);
          const legacyOwners = await tx.select().from(residentUnifiAccountsTable).where(and(
            eq(residentUnifiAccountsTable.siteId, site.id), eq(residentUnifiAccountsTable.unifiUserId, id),
          ));
          if (legacyOwners.some((owner) => owner.residentId !== resident.id)) {
            throw new Error("IDENTITY_REVIEW_REQUIRED: Console account has another local owner, including archived profiles.");
          }
          const primaryOwners = await tx.select({ id: residentsTable.id }).from(residentsTable).where(eq(residentsTable.unifiUserId, id));
          if (primaryOwners.some((owner) => owner.id !== resident.id)) {
            throw new Error("IDENTITY_REVIEW_REQUIRED: Console account has another legacy profile owner.");
          }
          await tx.insert(syncAccountClaimsTable).values({ siteId: site.id, residentId: resident.id, unifiUserId: id }).onConflictDoNothing();
          const [claim] = await tx.select().from(syncAccountClaimsTable).where(and(
            eq(syncAccountClaimsTable.siteId, site.id), eq(syncAccountClaimsTable.unifiUserId, id),
          ));
          if (claim?.residentId !== resident.id) throw new Error("IDENTITY_REVIEW_REQUIRED: Console account is exclusively claimed by another profile.");
          await upsertAccountRow(resident.id, site.id, id, "pending", null, undefined, tx);
          if (attempt) {
            const confirmed = await tx.update(syncCreationAttemptsTable).set({
              state: "confirmed", unifiUserId: id, updatedAt: new Date(),
            }).where(and(
              eq(syncCreationAttemptsTable.siteId, site.id),
              eq(syncCreationAttemptsTable.residentId, resident.id),
              eq(syncCreationAttemptsTable.fingerprint, attempt.fingerprint),
            )).returning({ residentId: syncCreationAttemptsTable.residentId });
            if (confirmed.length !== 1) throw new Error("IDENTITY_REVIEW_REQUIRED: Creation history changed before account finalization.");
          }
          await assertHeld();
        });
      },
      sync: (id, omitEmail = false) => {
        omittedEmail = omitEmail;
        return client.syncResident({
          unifiUserId: id,
          firstName: resident.firstName,
          lastName: resident.lastName,
          ...syncIdentityContacts(resident),
          omitEmail,
          role: resident.role,
        });
      },
    });

    await assertHeld();

    // While the duplicate check is paused, record (never block) new accounts
    // whose person may already exist on this gate or in the portal.
    if (IDENTITY_SCAN_PAUSED && state.creationStarted && !existing?.unifiUserId) {
      try {
        const { matches, checkError } = await findPossibleDuplicates(
          resident, localResidents, (keyword) => client.searchUsers(keyword), unifiUserId,
        );
        await logPossibleDuplicates({
          residentId: resident.id, residentName: `${resident.firstName} ${resident.lastName}`,
          siteId: site.id, siteName: site.name, unifiUserId, matches, checkError,
        });
      } catch (err) {
        log.warn({ site: site.slug, err }, "Possible-duplicate logging failed (sync continues)");
      }
    }

    const optionalWarnings: string[] = omittedEmail ? ["Shared email kept in the portal and omitted on this gate"] : [];
    const requiredFailures: string[] = [];

    // Assign resident to the appropriate group on this site (name-based lookup).
    // Off by default: on this NVR firmware every group-assignment call returns
    // SUCCESS but has no effect (see assignUserToGroup), so it only cost two
    // extra requests per resident per gate. Set UNIFI_ASSIGN_GROUPS=true to
    // re-enable it, e.g. after a firmware upgrade.
    if (targetGroupName && ASSIGN_GROUPS) {
      try {
        const siteGroups = await client.listUserGroups({ cached: true });
        const targetGroup = siteGroups.find(
          (g) => g.name.trim().toLowerCase() === targetGroupName.toLowerCase(),
        );
        if (targetGroup) {
          await client.assignUserToGroup(targetGroup.id, unifiUserId);
        } else {
          log.info({ site: site.slug, targetGroupName }, "No matching group found on this site — skipping group assignment");
        }
      } catch (err) {
        optionalWarnings.push(`Group: ${err instanceof Error ? err.message : String(err)}`);
        log.warn({ site: site.slug, unifiUserId, targetGroupName, err }, "Group assignment failed (non-fatal)");
      }
    }

    const uniqueLicensePlates = [...new Set(
      vehicles
        .map((vehicle) => normalizeVehiclePlate(vehicle.licensePlate).licensePlate)
        .filter(Boolean),
    )];
    if (uniqueLicensePlates.length > 0) {
      try {
        await client.assignLicensePlates(unifiUserId, uniqueLicensePlates);
      } catch (err) {
        requiredFailures.push(`LPR: ${err instanceof Error ? err.message : String(err)}`);
        log.error({ site: site.slug, unifiUserId, err }, "Required license plate sync failed");
      }
    }

    log.info({ site: site.slug, unifiUserId, credCount: creds.length }, "Assigning credentials to site");
    const acceptedPins = new Set<string>();
    for (const cred of creds) {
      if (cred.type === "pin") {
        if (!cred.pinValue) {
          requiredFailures.push("PIN: local credential has no PIN value");
        } else {
          try {
            // Only a write the gate accepted for this exact user counts; any
            // duplicate refusal stays a failure (PINs must be unique).
            await client.assignPinToUser(unifiUserId, cred.pinValue);
            acceptedPins.add(cred.pinValue);
          } catch (err) {
            requiredFailures.push(`PIN: ${err instanceof Error ? err.message : String(err)}`);
            log.error({ site: site.slug, unifiUserId, err }, "Required PIN sync failed");
          }
        }
      }
      if (cred.type === "nfc") {
        if (!cred.nfcToken) {
          requiredFailures.push("NFC: local credential has no NFC token");
        } else {
          try {
            await client.assignNfcToUser(unifiUserId, cred.nfcToken);
          } catch (err) {
            requiredFailures.push(`NFC: ${err instanceof Error ? err.message : String(err)}`);
            log.error({ site: site.slug, unifiUserId, err }, "Required NFC sync failed");
          }
        }
      }
      // mobile_app credentials are tracked in ResiSync but cannot be provisioned via the
      // Developer API on this firmware (touch_pass endpoint does not exist). Staff must send
      // the Endpoint app invite manually from the UniFi dashboard for these residents.
    }

    // Successful writes alone are not proof of the full credential set. In
    // particular, multiple PIN writes may silently replace the previous PIN.
    if (creds.length > 0) {
      try {
        const current = await client.getUser(unifiUserId);
        const envelope = { code: "SUCCESS", data: current };
        for (const credential of creds) {
          if (credential.type === "pin" && !confirmsExpectedPinToken(envelope, unifiUserId, credential.pinValue ?? "") &&
            !confirmsAcceptedHashedPin(current, unifiUserId, credential.pinValue, acceptedPins, creds)) {
            requiredFailures.push("PIN: full credential set was not confirmed by read-back");
          }
          if (credential.type === "nfc" && !confirmsExpectedNfcToken(envelope, unifiUserId, credential.nfcToken ?? "")) {
            requiredFailures.push("NFC: full credential set was not confirmed by read-back");
          }
          if (credential.type === "mobile_app") {
            requiredFailures.push("Mobile app: provisioning and credential ownership verification are unsupported; staff review required");
          }
        }
      } catch (error) {
        requiredFailures.push(`Credential read-back failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // EZ-TAG is not live yet: retain vehicle tags, but do not convert, validate,
    // or provision them. Ordinary NFC credentials above remain required.
    // Re-enable only when staff explicitly request the EZ-TAG rollout.
    const ezTagsExcluded = vehicles.some((vehicle) => Boolean(vehicle.rfidTag));
    if (ezTagsExcluded) {
      log.info({ site: site.slug, unifiUserId }, "EZ-TAG sync paused; stored vehicle tags left unchanged");
    }

    try {
      await syncAndVerifyAccessPolicies(client, unifiUserId, site, policyRows, log);
    } catch (err) {
      requiredFailures.push(`Access policy: ${err instanceof Error ? err.message : String(err)}`);
      log.error({ site: site.slug, unifiUserId, err }, "Required access policy sync failed");
    }

    const operationResult = resolveSyncOperationResult(requiredFailures, optionalWarnings);
    if (!operationResult.success) {
      await upsertAccountRow(
        resident.id,
        site.id,
        unifiUserId,
        "error",
        operationResult.syncError,
      );
      return {
        siteId: site.id,
        siteName: site.name,
        siteSlug: site.slug,
        success: false,
        unifiUserId,
        message: operationResult.message,
      };
    }

    await upsertAccountRow(resident.id, site.id, unifiUserId, "synced", null, new Date());
    log.info({ site: site.slug, unifiUserId }, "Site sync complete");
    return {
      siteId: site.id,
      siteName: site.name,
      siteSlug: site.slug,
      success: true,
      unifiUserId,
      message: ezTagsExcluded
        ? `${operationResult.message} (EZ-TAG excluded; not currently live)`
        : operationResult.message,
    };
  } catch (err) {
    const siteErr = err instanceof Error ? err.message : String(err);
    const isBridgeMissing = siteErr.includes("Unknown site:") || siteErr.includes("token not configured");

    if (isBridgeMissing) {
      const msg = `Bridge not running for ${site.name}`;
      await upsertAccountRow(resident.id, site.id, null, "not_synced", msg);
      log.warn({ site: site.slug }, "Site bridge not connected (soft warning)");
      return { siteId: site.id, siteName: site.name, siteSlug: site.slug, success: false, unifiUserId: null, message: msg };
    }

    // Without the UniFi user ID, required access policies cannot be assigned or
    // verified. Keep this visible as an error so staff can retry after resolving
    // the account lookup mismatch.
    if (siteErr === "Already exists in UniFi") {
      const msg = "UniFi account already exists, but its user ID could not be found; access policy was not verified";
      await upsertAccountRow(resident.id, site.id, null, "error", msg);
      log.error({ site: site.slug }, "Existing UniFi account has no usable ID for policy verification");
      return { siteId: site.id, siteName: site.name, siteSlug: site.slug, success: false, unifiUserId: null, message: msg };
    }

    await upsertAccountRow(resident.id, site.id, null, "error", siteErr);
    log.error({ site: site.slug, err }, "Site sync failed");
    return { siteId: site.id, siteName: site.name, siteSlug: site.slug, success: false, unifiUserId: null, message: siteErr };
  }
}

// ─── Main export — syncs resident to all active sites in parallel ─────────────

export async function syncResidentFull(
  residentId: number,
  log: Logger = rootLogger,
  siteIds?: number[],
  observer?: SyncResidentObserver,
  /** Bulk runs share one complete gate read across all residents. */
  runInventory?: SyncRunInventory,
): Promise<ResidentSyncResult> {
  await assertResidentNotMergeLocked(db, residentId);
  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(eq(residentsTable.id, residentId));
  if (!resident) throw new Error(`Resident ${residentId} not found`);

  // Skip archived residents — their access is suspended at the sync layer
  if (resident.archivedAt) {
    const syncedAt = new Date();
    return {
      success: false,
      residentId,
      unifiUserId: null,
      message: "Resident is archived — sync skipped",
      syncedAt,
      siteResults: [],
    };
  }

  const plateConflict = await findResidentPlateSyncConflict(residentId);
  if (plateConflict) {
    const syncedAt = new Date();
    const conflictMessage =
      `Duplicate license plate ownership must be resolved before UniFi sync: ${plateConflict.normalizedPlate}`;
    await db
      .update(residentsTable)
      .set({
        syncStatus: "error",
        syncError: conflictMessage,
        syncedAt,
        hasPendingChanges: true,
      })
      .where(eq(residentsTable.id, residentId));
    log.error(
      {
        residentId,
        normalizedPlate: plateConflict.normalizedPlate,
        conflictingResidentIds: plateConflict.conflicts.map((conflict) => conflict.residentId),
      },
      "Resident sync blocked because a license plate has multiple active owners",
    );
    return {
      success: false,
      residentId,
      unifiUserId: null,
      message: conflictMessage,
      syncedAt,
      siteResults: [],
    };
  }

  // Gate tenants: only allow sync if their lease is approved and not yet expired
  if (resident.residentType === "tenant") {
    const now = new Date();
    if (!resident.leaseExpiresAt) {
      const syncedAt = new Date();
      await db
        .update(residentsTable)
        .set({ syncStatus: "error", syncError: "Tenant lease not approved — approve the tenant registration first", syncedAt })
        .where(eq(residentsTable.id, residentId));
      return {
        success: false,
        residentId,
        unifiUserId: null,
        message: "Tenant lease not approved — approve the tenant registration first",
        syncedAt,
        siteResults: [],
      };
    }
    if (resident.leaseExpiresAt <= now) {
      const syncedAt = new Date();
      const expiredMsg = `Tenant lease expired on ${resident.leaseExpiresAt.toISOString().slice(0, 10)}`;
      await db
        .update(residentsTable)
        .set({ syncStatus: "error", syncError: expiredMsg, syncedAt })
        .where(eq(residentsTable.id, residentId));
      return {
        success: false,
        residentId,
        unifiUserId: null,
        message: expiredMsg,
        syncedAt,
        siteResults: [],
      };
    }
  }

  const allActiveSites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));

  // When siteIds is provided, restrict fan-out to only those sites
  const targetSites =
    siteIds && siteIds.length > 0
      ? allActiveSites.filter((s) => siteIds.includes(s.id))
      : allActiveSites;

  if (targetSites.length === 0) {
    const syncedAt = new Date();
    const msg = siteIds && siteIds.length > 0
      ? "None of the requested sites are active"
      : "No active UniFi sites configured";
    await db
      .update(residentsTable)
      .set({ syncStatus: "error", syncError: msg, syncedAt })
      .where(eq(residentsTable.id, residentId));
    return { success: false, residentId, unifiUserId: null, message: msg, syncedAt, siteResults: [] };
  }

  // ── Per-gate sync. Gates are independent NVRs, each guarded by its own site
  // lock, so a resident is synced to several gates at once (bounded by
  // SYNC_SITE_CONCURRENCY). Calls to any single gate are still sequential.
  const residentName = `${resident.firstName} ${resident.lastName}`;
  const siteResults: SiteSyncOutcome[] = await mapWithConcurrency(targetSites, siteConcurrency(), async (site) => {
    // Progress reporting is observational only.  In particular, a broken
    // observer must never turn a successful console operation into a failed
    // resident sync.
    if (observer?.onSiteStart) {
      try {
        await observer.onSiteStart({
          residentId,
          residentName,
          siteId: site.id,
          siteName: site.name,
          siteSlug: site.slug,
        });
      } catch (observerError) {
        log.warn({ err: observerError, site: site.slug }, "Site sync progress observer failed on start");
      }
    }

    let outcome: SiteSyncOutcome;
    try {
      outcome = await withSyncSiteLock(site.id, async (assertHeld) => {
        // The local profile and mapping must be read AFTER acquiring the lock,
        // not from another queued full-sync invocation's stale snapshot.
        const [current] = await db.select().from(residentsTable).where(eq(residentsTable.id, resident.id));
        if (!current || current.archivedAt) throw new Error("Resident is missing or archived — sync stopped.");
        if (current.residentType === "tenant" && (!current.leaseExpiresAt || current.leaseExpiresAt <= new Date())) {
          throw new Error("Tenant lease is unapproved or expired — sync stopped.");
        }
        // Credentials and policies can change while this job waits for the
        // site lock. Do not provision the earlier, possibly revoked snapshot.
        const [vehicles, creds, policyRows] = await Promise.all([
          db.select({ licensePlate: vehiclesTable.licensePlate, rfidTag: vehiclesTable.rfidTag }).from(vehiclesTable).where(eq(vehiclesTable.residentId, residentId)),
          db.select().from(credentialsTable).where(eq(credentialsTable.residentId, residentId)),
          db.select({ policy: accessPoliciesTable }).from(residentAccessPoliciesTable)
            .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
            .where(eq(residentAccessPoliciesTable.residentId, residentId)),
        ]);
        const conflict = await findResidentPlateSyncConflict(residentId);
        if (conflict) throw conflict;
        return syncResidentToSite(current, site, vehicles, creds, policyRows, log, assertHeld, runInventory);
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      upsertAccountRow(resident.id, site.id, null, "error", errMsg).catch((e) =>
        log.warn({ e }, "failed to record site sync error in DB"),
      );
      outcome = { siteId: site.id, siteName: site.name, siteSlug: site.slug, success: false, unifiUserId: null, message: errMsg };
    }

    if (observer?.onSiteComplete) {
      try {
        await observer.onSiteComplete({ residentId, residentName, outcome });
      } catch (observerError) {
        log.warn({ err: observerError, site: site.slug }, "Site sync progress observer failed on completion");
      }
    }
    return outcome;
  });

  const successes = siteResults.filter((r) => r.success);
  const primaryUnifiUserId = successes[0]?.unifiUserId ?? null;
  const syncedAt = new Date();
  const failWarnings = siteResults.filter((r) => !r.success).map((r) => `${r.siteName}: ${r.message}`);
  const allTargetSitesSynced = siteResults.length === targetSites.length && siteResults.every((result) => result.success);

  // A successful targeted retry must not hide a missing policy on another active
  // site. The operation result reflects its targets; the resident's global status
  // reflects every active site.
  const allPerSiteRows = await db
    .select({
      siteId: residentUnifiAccountsTable.siteId,
      syncStatus: residentUnifiAccountsTable.syncStatus,
      syncError: residentUnifiAccountsTable.syncError,
    })
    .from(residentUnifiAccountsTable)
    .where(eq(residentUnifiAccountsTable.residentId, residentId));
  const allActiveSitesSynced = allActiveSites.every((site) =>
    allPerSiteRows.some((row) => row.siteId === site.id && row.syncStatus === "synced"),
  );
  const activeSiteFailures = allActiveSites.flatMap((site) => {
    const row = allPerSiteRows.find((account) => account.siteId === site.id);
    if (row?.syncStatus === "synced") return [];
    return [`${site.name}: ${row?.syncError ?? "Not synced"}`];
  });
  const overallStatus = allActiveSitesSynced ? "synced" : "error";
  const overallError = activeSiteFailures.length > 0 ? activeSiteFailures.join("; ") : null;

  await assertResidentNotMergeLocked(db, residentId);
  await db
    .update(residentsTable)
    .set({
      syncStatus: overallStatus,
      unifiUserId: primaryUnifiUserId ?? resident.unifiUserId,
      syncError: overallError,
      syncedAt,
      hasPendingChanges: !allActiveSitesSynced,
    })
    .where(eq(residentsTable.id, residentId));

  await logActivity(
    "resident",
    residentId,
    `${resident.firstName} ${resident.lastName}`,
    allTargetSitesSynced ? "synced" : "sync_failed",
    allTargetSitesSynced ? "success" : "error",
    overallError ?? undefined,
  );

  return {
    success: allTargetSitesSynced,
    residentId,
    unifiUserId: primaryUnifiUserId,
    message:
      failWarnings.length > 0
        ? `Synced to ${successes.length}/${targetSites.length} site(s) (${failWarnings.join("; ")})`
        : `Resident synced to ${targetSites.length} UniFi site(s)`,
    syncedAt,
    siteResults,
  };
}
