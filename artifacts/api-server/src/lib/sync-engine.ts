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
} from "@workspace/db";
import { createSiteClient, isRealEmail } from "./unifi";
import { ezTagToWiegand26Hex } from "./wiegand";
import { logActivity } from "./activity";
import { logger as rootLogger } from "./logger";
import { resolveSyncOperationResult } from "./sync-operation-result";
import {
  findVehiclePlateConflicts,
  normalizeVehiclePlate,
  VehiclePlateConflictError,
} from "./vehicle-plate-normalization";
import type { Logger } from "pino";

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

async function findResidentPlateSyncConflict(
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

// ─── Upsert a per-site account row ───────────────────────────────────────────

async function upsertAccountRow(
  residentId: number,
  siteId: number,
  unifiUserId: string | null,
  status: "synced" | "error" | "not_synced" | "pending",
  syncError: string | null,
  syncedAt?: Date,
) {
  const [existing] = await db
    .select({ id: residentUnifiAccountsTable.id })
    .from(residentUnifiAccountsTable)
    .where(
      and(
        eq(residentUnifiAccountsTable.residentId, residentId),
        eq(residentUnifiAccountsTable.siteId, siteId),
      ),
    );

  if (existing) {
    await db
      .update(residentUnifiAccountsTable)
      .set({
        ...(unifiUserId !== null ? { unifiUserId } : {}),
        syncStatus: status,
        syncError,
        ...(syncedAt ? { syncedAt } : {}),
      })
      .where(eq(residentUnifiAccountsTable.id, existing.id));
  } else {
    await db.insert(residentUnifiAccountsTable).values({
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

async function syncAndVerifyAccessPolicies(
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
    () => client.fetchPolicies(),
    site.slug,
    log,
  );
  const sitePolicyByName = new Map(
    sitePolicies.map((policy) => [policy.name.trim().toLowerCase(), policy]),
  );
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
      assignedPolicies = await client.getUserAccessPolicies(unifiUserId);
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
    const assignedPolicyNames = new Set(
      assignedPolicies.map((policy) => policy.name.trim().toLowerCase()).filter(Boolean),
    );
    missingPolicies = matchingPolicies.filter(
      (policy) => !assignedPolicyIds.has(policy.id) && !assignedPolicyNames.has(policy.name.trim().toLowerCase()),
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

async function syncResidentToSite(
  resident: ResidentRow,
  site: SiteRow,
  vehicles: { licensePlate: string; rfidTag: string | null }[],
  creds: { type: string; pinValue: string | null; nfcToken: string | null }[],
  policyRows: { policy: { name: string; unifiPolicyId: string | null } }[],
  log: Logger,
): Promise<SiteSyncOutcome> {
  const token = process.env[site.tokenEnvKey];

  if (!token) {
    const errorMsg = `API token not configured (env: ${site.tokenEnvKey})`;
    await upsertAccountRow(resident.id, site.id, null, "error", errorMsg);
    return { siteId: site.id, siteName: site.name, siteSlug: site.slug, success: false, unifiUserId: null, message: errorMsg };
  }

  const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);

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
    const unifiUserId = await client.syncResident({
      unifiUserId: existing?.unifiUserId ?? null,
      firstName: resident.firstName,
      lastName: resident.lastName,
      email: resident.email ?? "",
      phone: resident.phone ?? "",
      role: resident.role,
    });

    await upsertAccountRow(resident.id, site.id, unifiUserId, "pending", null);

    const optionalWarnings: string[] = [];
    const requiredFailures: string[] = [];

    // Assign resident to the appropriate group on this site (name-based lookup).
    if (targetGroupName) {
      try {
        const siteGroups = await client.listUserGroups();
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
    for (const cred of creds) {
      if (cred.type === "pin") {
        if (!cred.pinValue) {
          requiredFailures.push("PIN: local credential has no PIN value");
        } else {
          try {
            await client.assignPinToUser(unifiUserId, cred.pinValue);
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

    // Assign EZ Tags as Wiegand-26 NFC credentials so gate readers recognize windshield transponders.
    for (const vehicle of vehicles) {
      if (!vehicle.rfidTag) continue;
      const nfcToken = ezTagToWiegand26Hex(vehicle.rfidTag);
      if (!nfcToken) {
        requiredFailures.push(`EZ Tag NFC: invalid EZ tag ${vehicle.rfidTag}`);
        log.error({ site: site.slug, unifiUserId, rfidTag: vehicle.rfidTag }, "Required EZ tag Wiegand conversion failed");
        continue;
      }
      try {
        await client.assignNfcToUser(unifiUserId, nfcToken);
      } catch (err) {
        requiredFailures.push(`EZ Tag NFC: ${err instanceof Error ? err.message : String(err)}`);
        log.error({ site: site.slug, unifiUserId, rfidTag: vehicle.rfidTag, err }, "Required EZ tag NFC sync failed");
      }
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
      message: operationResult.message,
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
): Promise<ResidentSyncResult> {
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

  const [vehicles, creds, policyRows] = await Promise.all([
    db.select({ licensePlate: vehiclesTable.licensePlate, rfidTag: vehiclesTable.rfidTag }).from(vehiclesTable).where(eq(vehiclesTable.residentId, residentId)),
    db.select().from(credentialsTable).where(eq(credentialsTable.residentId, residentId)),
    db
      .select({ policy: accessPoliciesTable })
      .from(residentAccessPoliciesTable)
      .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
      .where(eq(residentAccessPoliciesTable.residentId, residentId)),
  ]);

  // ── Sequential site sync — one site at a time to avoid flooding the UniFi
  // console with parallel API calls across multiple bridges simultaneously.
  const siteResults: SiteSyncOutcome[] = [];
  const residentName = `${resident.firstName} ${resident.lastName}`;
  for (const site of targetSites) {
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
      outcome = await syncResidentToSite(resident, site, vehicles, creds, policyRows, log);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      upsertAccountRow(resident.id, site.id, null, "error", errMsg).catch((e) =>
        log.warn({ e }, "failed to record site sync error in DB"),
      );
      outcome = { siteId: site.id, siteName: site.name, siteSlug: site.slug, success: false, unifiUserId: null, message: errMsg };
    }
    siteResults.push(outcome);

    if (observer?.onSiteComplete) {
      try {
        await observer.onSiteComplete({ residentId, residentName, outcome });
      } catch (observerError) {
        log.warn({ err: observerError, site: site.slug }, "Site sync progress observer failed on completion");
      }
    }
  }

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
