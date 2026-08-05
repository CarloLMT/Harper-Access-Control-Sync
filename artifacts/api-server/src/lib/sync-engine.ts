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

    const syncedAt = new Date();
    await upsertAccountRow(resident.id, site.id, unifiUserId, "synced", null, syncedAt);

    const warnings: string[] = [];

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
        warnings.push(`Group: ${err instanceof Error ? err.message : String(err)}`);
        log.warn({ site: site.slug, unifiUserId, targetGroupName, err }, "Group assignment failed (non-fatal)");
      }
    }

    if (vehicles.length > 0) {
      try {
        await client.assignLicensePlates(unifiUserId, vehicles.map((v) => v.licensePlate));
      } catch (err) {
        warnings.push(`LPR: ${err instanceof Error ? err.message : String(err)}`);
        log.warn({ site: site.slug, unifiUserId, err }, "License plate sync failed (non-fatal)");
      }
    }

    log.info({ site: site.slug, unifiUserId, credCount: creds.length }, "Assigning credentials to site");
    for (const cred of creds) {
      if (cred.type === "pin" && cred.pinValue) {
        try {
          await client.assignPinToUser(unifiUserId, cred.pinValue);
        } catch (err) {
          warnings.push(`PIN: ${err instanceof Error ? err.message : String(err)}`);
          log.warn({ site: site.slug, unifiUserId, err }, "PIN sync failed (non-fatal)");
        }
      }
      if (cred.type === "nfc" && cred.nfcToken) {
        try {
          await client.assignNfcToUser(unifiUserId, cred.nfcToken);
        } catch (err) {
          warnings.push(`NFC: ${err instanceof Error ? err.message : String(err)}`);
          log.warn({ site: site.slug, unifiUserId, err }, "NFC sync failed (non-fatal)");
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
        log.warn({ site: site.slug, unifiUserId, rfidTag: vehicle.rfidTag }, "EZ tag Wiegand conversion failed — skipping");
        continue;
      }
      try {
        await client.assignNfcToUser(unifiUserId, nfcToken);
      } catch (err) {
        warnings.push(`EZ Tag NFC: ${err instanceof Error ? err.message : String(err)}`);
        log.warn({ site: site.slug, unifiUserId, rfidTag: vehicle.rfidTag, err }, "EZ tag NFC sync failed (non-fatal)");
      }
    }

    // Resolve policy IDs for this specific site by name only.
    // Each NVR has its own set of policy UUIDs — the stored unifiPolicyId belongs to
    // whichever site it was first synced from and must NOT be sent to other sites.
    // If a policy name isn't found on this site it is simply skipped (it may be
    // site-specific, e.g. "Residents Access - Palmetto" won't exist on Pool Barn).
    let sitePolicies: { id: string; name: string }[] = [];
    try {
      sitePolicies = await client.fetchPolicies();
    } catch (err) {
      log.warn({ site: site.slug, err }, "Could not fetch site policies for ID resolution (non-fatal)");
    }
    const sitePolicyByName = new Map(sitePolicies.map((p) => [p.name.trim().toLowerCase(), p.id]));

    const policyIds = [
      ...new Set(
        policyRows
          .map((r) => sitePolicyByName.get(r.policy.name?.trim().toLowerCase() ?? "") ?? null)
          .filter((id): id is string => !!id),
      ),
    ];

    if (policyIds.length > 0) {
      log.info({ site: site.slug, unifiUserId, policyIds }, "Assigning access policies to site");
      try {
        await client.assignPoliciesToUser(unifiUserId, policyIds);
      } catch (err) {
        warnings.push(`Policies: ${err instanceof Error ? err.message : String(err)}`);
        log.warn({ site: site.slug, unifiUserId, err }, "Policy sync failed (non-fatal)");
      }

      // Endpoint (Access app) invites are currently disabled.
      // Re-enable by restoring the sendEndpointInvite call here.
    }

    log.info({ site: site.slug, unifiUserId }, "Site sync complete");
    return {
      siteId: site.id,
      siteName: site.name,
      siteSlug: site.slug,
      success: true,
      unifiUserId,
      message: warnings.length > 0 ? `Synced (warnings: ${warnings.join("; ")})` : "Synced",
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

    // "Already exists in UniFi" means the account is there — we just can't retrieve
    // the ID (name/email mismatch in our DB). Count it as synced so the resident
    // doesn't show as an error and block bulk-sync retries.
    if (siteErr === "Already exists in UniFi") {
      await upsertAccountRow(resident.id, site.id, null, "synced", null, new Date());
      log.info({ site: site.slug }, "Already exists in UniFi — marking site as synced");
      return { siteId: site.id, siteName: site.name, siteSlug: site.slug, success: true, unifiUserId: null, message: "Already exists in UniFi" };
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
  for (const site of targetSites) {
    try {
      const outcome = await syncResidentToSite(resident, site, vehicles, creds, policyRows, log);
      siteResults.push(outcome);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      upsertAccountRow(resident.id, site.id, null, "error", errMsg).catch((e) =>
        log.warn({ e }, "failed to record site sync error in DB"),
      );
      siteResults.push({ siteId: site.id, siteName: site.name, siteSlug: site.slug, success: false, unifiUserId: null, message: errMsg });
    }
  }

  const successes = siteResults.filter((r) => r.success);
  const atLeastOneSuccess = successes.length > 0;
  const primaryUnifiUserId = successes[0]?.unifiUserId ?? null;
  const syncedAt = new Date();
  const failWarnings = siteResults.filter((r) => !r.success).map((r) => `${r.siteName}: ${r.message}`);
  const overallError = failWarnings.length > 0 ? failWarnings.join("; ") : null;

  // Determine overall status by consulting ALL per-site rows, not just this run's results.
  // A resident keeps "synced" as long as at least one site row is synced — even if another
  // site errored this run. Only downgrade to "error" when no site has a working account.
  const allPerSiteRows = await db
    .select({ syncStatus: residentUnifiAccountsTable.syncStatus })
    .from(residentUnifiAccountsTable)
    .where(eq(residentUnifiAccountsTable.residentId, residentId));
  const anySiteSynced = allPerSiteRows.some((r) => r.syncStatus === "synced");
  const overallStatus = anySiteSynced ? "synced" : "error";

  await db
    .update(residentsTable)
    .set({
      syncStatus: overallStatus,
      unifiUserId: primaryUnifiUserId ?? resident.unifiUserId,
      syncError: overallError,
      syncedAt,
      hasPendingChanges: false,
    })
    .where(eq(residentsTable.id, residentId));

  await logActivity(
    "resident",
    residentId,
    `${resident.firstName} ${resident.lastName}`,
    atLeastOneSuccess ? "synced" : "sync_failed",
    atLeastOneSuccess ? "success" : "error",
    overallError ?? undefined,
  );

  return {
    success: atLeastOneSuccess,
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
