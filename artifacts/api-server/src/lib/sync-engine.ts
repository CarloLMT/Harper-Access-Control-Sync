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
import { createSiteClient } from "./unifi";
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

export async function syncResidentFull(
  residentId: number,
  log: Logger = rootLogger,
): Promise<ResidentSyncResult> {
  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(eq(residentsTable.id, residentId));
  if (!resident) throw new Error(`Resident ${residentId} not found`);

  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));

  if (sites.length === 0) {
    const syncedAt = new Date();
    await db
      .update(residentsTable)
      .set({ syncStatus: "error", syncError: "No active UniFi sites configured", syncedAt })
      .where(eq(residentsTable.id, residentId));
    return {
      success: false,
      residentId,
      unifiUserId: null,
      message: "No active UniFi sites configured",
      syncedAt,
      siteResults: [],
    };
  }

  const vehicles = await db
    .select()
    .from(vehiclesTable)
    .where(eq(vehiclesTable.residentId, residentId));
  const creds = await db
    .select()
    .from(credentialsTable)
    .where(eq(credentialsTable.residentId, residentId));
  const policyRows = await db
    .select({ policy: accessPoliciesTable })
    .from(residentAccessPoliciesTable)
    .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
    .where(eq(residentAccessPoliciesTable.residentId, residentId));

  await db
    .update(residentsTable)
    .set({ syncStatus: "pending" })
    .where(eq(residentsTable.id, residentId));

  const siteResults: SiteSyncOutcome[] = [];
  const allWarnings: string[] = [];
  let primaryUnifiUserId: string | null = null;
  let atLeastOneSuccess = false;
  let allFailed = true;

  for (const site of sites) {
    const token = process.env[site.tokenEnvKey];

    if (!token) {
      const errorMsg = `API token not configured (env: ${site.tokenEnvKey})`;
      const [existing] = await db
        .select()
        .from(residentUnifiAccountsTable)
        .where(
          and(
            eq(residentUnifiAccountsTable.residentId, residentId),
            eq(residentUnifiAccountsTable.siteId, site.id),
          ),
        );
      if (existing) {
        await db
          .update(residentUnifiAccountsTable)
          .set({ syncStatus: "error", syncError: errorMsg })
          .where(
            and(
              eq(residentUnifiAccountsTable.residentId, residentId),
              eq(residentUnifiAccountsTable.siteId, site.id),
            ),
          );
      } else {
        await db.insert(residentUnifiAccountsTable).values({
          residentId,
          siteId: site.id,
          syncStatus: "error",
          syncError: errorMsg,
        });
      }
      allWarnings.push(`${site.name}: token not configured`);
      siteResults.push({
        siteId: site.id,
        siteName: site.name,
        siteSlug: site.slug,
        success: false,
        unifiUserId: null,
        message: errorMsg,
      });
      continue;
    }

    const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);

    try {
      const [existing] = await db
        .select()
        .from(residentUnifiAccountsTable)
        .where(
          and(
            eq(residentUnifiAccountsTable.residentId, residentId),
            eq(residentUnifiAccountsTable.siteId, site.id),
          ),
        );

      const existingUnifiId =
        existing?.unifiUserId ?? (site.slug === "palmetto-fabric" ? resident.unifiUserId : null);

      const unifiUserId = await client.syncResident({
        unifiUserId: existingUnifiId ?? null,
        firstName: resident.firstName,
        lastName: resident.lastName,
        email: resident.email,
        phone: resident.phone ?? "",
        role: resident.role,
      });

      const syncedAt = new Date();
      if (existing) {
        await db
          .update(residentUnifiAccountsTable)
          .set({ unifiUserId, syncStatus: "synced", syncError: null, syncedAt })
          .where(
            and(
              eq(residentUnifiAccountsTable.residentId, residentId),
              eq(residentUnifiAccountsTable.siteId, site.id),
            ),
          );
      } else {
        await db.insert(residentUnifiAccountsTable).values({
          residentId,
          siteId: site.id,
          unifiUserId,
          syncStatus: "synced",
          syncedAt,
        });
      }

      if (!primaryUnifiUserId || site.slug === "palmetto-fabric") {
        primaryUnifiUserId = unifiUserId;
      }
      atLeastOneSuccess = true;
      allFailed = false;

      // Sync license plates (non-fatal)
      if (vehicles.length > 0) {
        try {
          await client.assignLicensePlates(
            unifiUserId,
            vehicles.map((v) => v.licensePlate),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          allWarnings.push(`${site.name} LPR: ${msg}`);
          log.warn({ site: site.slug, unifiUserId, err }, "License plate sync failed (non-fatal)");
        }
      }

      // Sync PINs (non-fatal)
      for (const cred of creds) {
        if (cred.type === "pin" && cred.pinValue) {
          try {
            await client.assignPinToUser(unifiUserId, cred.pinValue);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            allWarnings.push(`${site.name} PIN: ${msg}`);
            log.warn({ site: site.slug, unifiUserId, err }, "PIN sync failed (non-fatal)");
          }
        }
      }

      // Sync NFC cards (non-fatal)
      for (const cred of creds) {
        if (cred.type === "nfc" && cred.nfcToken) {
          try {
            await client.assignNfcToUser(unifiUserId, cred.nfcToken);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            allWarnings.push(`${site.name} NFC: ${msg}`);
            log.warn({ site: site.slug, unifiUserId, err }, "NFC sync failed (non-fatal)");
          }
        }
      }

      // Sync access policies (non-fatal)
      for (const { policy } of policyRows) {
        if (policy.unifiPolicyId) {
          try {
            await client.assignPolicyToUser(unifiUserId, policy.unifiPolicyId);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            allWarnings.push(`${site.name} policy ${policy.name}: ${msg}`);
            log.warn({ site: site.slug, unifiUserId, err }, "Policy sync failed (non-fatal)");
          }
        }
      }

      siteResults.push({
        siteId: site.id,
        siteName: site.name,
        siteSlug: site.slug,
        success: true,
        unifiUserId,
        message: "Synced",
      });
      log.info({ site: site.slug, unifiUserId }, "Site sync complete");
    } catch (err) {
      const siteErr = err instanceof Error ? err.message : String(err);
      const isBridgeNotConnected =
        siteErr.includes("Unknown site:") || siteErr.includes("token not configured");

      if (isBridgeNotConnected) {
        const notConnectedMsg = `Bridge not running for ${site.name}`;
        allWarnings.push(`${site.name}: bridge not connected`);
        log.warn({ site: site.slug }, "Site bridge not connected (soft warning)");
        const [existing] = await db
          .select()
          .from(residentUnifiAccountsTable)
          .where(
            and(
              eq(residentUnifiAccountsTable.residentId, residentId),
              eq(residentUnifiAccountsTable.siteId, site.id),
            ),
          );
        if (existing) {
          await db
            .update(residentUnifiAccountsTable)
            .set({ syncStatus: "not_synced", syncError: notConnectedMsg })
            .where(
              and(
                eq(residentUnifiAccountsTable.residentId, residentId),
                eq(residentUnifiAccountsTable.siteId, site.id),
              ),
            );
        } else {
          await db.insert(residentUnifiAccountsTable).values({
            residentId,
            siteId: site.id,
            syncStatus: "not_synced",
            syncError: notConnectedMsg,
          });
        }
        siteResults.push({
          siteId: site.id,
          siteName: site.name,
          siteSlug: site.slug,
          success: false,
          unifiUserId: null,
          message: notConnectedMsg,
        });
      } else {
        allWarnings.push(`${site.name}: ${siteErr}`);
        log.error({ site: site.slug, err }, "Site sync failed");
        const [existing] = await db
          .select()
          .from(residentUnifiAccountsTable)
          .where(
            and(
              eq(residentUnifiAccountsTable.residentId, residentId),
              eq(residentUnifiAccountsTable.siteId, site.id),
            ),
          );
        if (existing) {
          await db
            .update(residentUnifiAccountsTable)
            .set({ syncStatus: "error", syncError: siteErr })
            .where(
              and(
                eq(residentUnifiAccountsTable.residentId, residentId),
                eq(residentUnifiAccountsTable.siteId, site.id),
              ),
            );
        } else {
          await db.insert(residentUnifiAccountsTable).values({
            residentId,
            siteId: site.id,
            syncStatus: "error",
            syncError: siteErr,
          });
        }
        allFailed = allFailed && true;
        siteResults.push({
          siteId: site.id,
          siteName: site.name,
          siteSlug: site.slug,
          success: false,
          unifiUserId: null,
          message: siteErr,
        });
      }
    }
  }

  const syncedAt = new Date();
  const overallStatus = allFailed ? "error" : "synced";
  const overallError = allWarnings.length > 0 ? allWarnings.join("; ") : null;

  await db
    .update(residentsTable)
    .set({
      syncStatus: overallStatus,
      unifiUserId: primaryUnifiUserId ?? resident.unifiUserId,
      syncError: overallError,
      syncedAt,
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
      allWarnings.length > 0
        ? `Synced to ${sites.length} site(s) (warnings: ${allWarnings.join("; ")})`
        : `Resident synced to ${sites.length} UniFi site(s)`,
    syncedAt,
    siteResults,
  };
}
