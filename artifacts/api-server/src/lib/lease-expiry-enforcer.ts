/**
 * Lease Expiry Enforcer — nightly scheduler that revokes UniFi access for
 * tenants whose lease has expired.
 *
 * Runs at midnight UTC every day. Also runs once on server startup to catch
 * any expirations that occurred while the server was down.
 *
 * Per-resident enforcement:
 * - If all UniFi account deletions succeed → syncStatus: "not_synced" (cleanly revoked)
 * - If any deletion fails → syncStatus: "error" (partial/unknown state, staff must sync manually)
 * - If the resident was never synced (no accounts) → syncStatus: "not_synced" (nothing to revoke)
 */

import { db, residentsTable, residentUnifiAccountsTable, unifiSitesTable } from "@workspace/db";
import { eq, and, lt, isNull, isNotNull } from "drizzle-orm";
import { logger } from "./logger";
import { createSiteClient } from "./unifi";
import { logActivity } from "./activity";

const ENFORCER_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function revokeExpiredTenants(): Promise<void> {
  const now = new Date();

  const expiredTenants = await db
    .select({
      id: residentsTable.id,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      leaseExpiresAt: residentsTable.leaseExpiresAt,
      source: residentsTable.source,
    })
    .from(residentsTable)
    .where(
      and(
        eq(residentsTable.residentType, "tenant"),
        isNull(residentsTable.archivedAt),
        isNotNull(residentsTable.leaseExpiresAt),
        lt(residentsTable.leaseExpiresAt, now),
        eq(residentsTable.syncStatus, "synced"),
      ),
    );

  if (expiredTenants.length === 0) {
    logger.debug("lease-expiry-enforcer: no expired tenants to revoke");
    return;
  }

  logger.info({ count: expiredTenants.length }, "lease-expiry-enforcer: revoking expired tenant access");

  for (const tenant of expiredTenants) {
    try {
      const expiryDate = tenant.leaseExpiresAt!.toISOString().slice(0, 10);
      let deleteFailed = false;

      if (tenant.source !== "unifi_import") {
        const accounts = await db
          .select({
            unifiUserId: residentUnifiAccountsTable.unifiUserId,
            siteSlug: unifiSitesTable.slug,
            tokenEnvKey: unifiSitesTable.tokenEnvKey,
            bridgeHost: unifiSitesTable.bridgeHost,
          })
          .from(residentUnifiAccountsTable)
          .innerJoin(unifiSitesTable, eq(residentUnifiAccountsTable.siteId, unifiSitesTable.id))
          .where(eq(residentUnifiAccountsTable.residentId, tenant.id))
          .then((rows) => rows.filter((r) => !!r.unifiUserId));

        await Promise.allSettled(
          accounts.map(async (account) => {
            const token = process.env[account.tokenEnvKey];
            if (!token) {
              logger.warn(
                { siteSlug: account.siteSlug, residentId: tenant.id },
                "lease-expiry-enforcer: no token for site — skipping delete",
              );
              deleteFailed = true;
              return;
            }
            try {
              const client = createSiteClient(account.siteSlug, token, account.bridgeHost ?? undefined);
              await client.deleteUser(account.unifiUserId!);
              logger.info(
                { siteSlug: account.siteSlug, residentId: tenant.id },
                "lease-expiry-enforcer: deleted UniFi user",
              );
            } catch (err) {
              logger.warn(
                { siteSlug: account.siteSlug, residentId: tenant.id, err },
                "lease-expiry-enforcer: deleteUser failed",
              );
              deleteFailed = true;
            }
          }),
        );
      }

      if (deleteFailed) {
        await db
          .update(residentsTable)
          .set({
            syncStatus: "error",
            syncError: `Lease expired ${expiryDate} — UniFi removal failed; please sync manually`,
          })
          .where(eq(residentsTable.id, tenant.id));

        await logActivity(
          "resident",
          tenant.id,
          `${tenant.firstName} ${tenant.lastName}`,
          "synced",
          "error",
          `Lease expired ${expiryDate} — UniFi removal failed; staff action required`,
        );

        logger.warn(
          { residentId: tenant.id, leaseExpiresAt: tenant.leaseExpiresAt },
          "lease-expiry-enforcer: set to error — UniFi removal incomplete",
        );
      } else {
        await db
          .update(residentsTable)
          .set({
            syncStatus: "not_synced",
            syncError: `Lease expired ${expiryDate}`,
          })
          .where(eq(residentsTable.id, tenant.id));

        await logActivity(
          "resident",
          tenant.id,
          `${tenant.firstName} ${tenant.lastName}`,
          "synced",
          "info",
          `Lease expired ${expiryDate} — UniFi access revoked automatically`,
        );

        logger.info(
          { residentId: tenant.id, leaseExpiresAt: tenant.leaseExpiresAt },
          "lease-expiry-enforcer: revoked access for expired tenant",
        );
      }
    } catch (err) {
      logger.error({ residentId: tenant.id, err }, "lease-expiry-enforcer: failed to process expired tenant");
    }
  }
}

function scheduleNextMidnightRun(): void {
  const now = new Date();
  const nextMidnight = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0),
  );
  const msUntilMidnight = nextMidnight.getTime() - now.getTime();

  setTimeout(() => {
    void revokeExpiredTenants().catch((err) =>
      logger.error({ err }, "lease-expiry-enforcer: midnight run error"),
    );
    setInterval(() => {
      void revokeExpiredTenants().catch((err) =>
        logger.error({ err }, "lease-expiry-enforcer: interval run error"),
      );
    }, ENFORCER_INTERVAL_MS);
  }, msUntilMidnight);
}

export function startLeaseExpiryEnforcer(): void {
  logger.info("lease-expiry-enforcer: starting");
  void revokeExpiredTenants().catch((err) =>
    logger.error({ err }, "lease-expiry-enforcer: startup run error"),
  );
  scheduleNextMidnightRun();
}
