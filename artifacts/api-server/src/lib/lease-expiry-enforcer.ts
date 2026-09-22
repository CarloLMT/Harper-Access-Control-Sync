/**
 * Lease Expiry Enforcer — nightly scheduler that:
 * 1. Sends pre-expiry warning emails (at ~30 days and ~7 days before expiry)
 * 2. Revokes UniFi access for tenants whose lease has expired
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
import { eq, and, lt, isNull, isNotNull, gte, lte } from "drizzle-orm";
import { logger } from "./logger";
import { createSiteClient } from "./unifi";
import { logActivity } from "./activity";
import { runBackgroundOperation } from "./dev-maintenance";
import {
  sendLeaseExpiringSoonEmail,
  sendLeaseRevokedEmail,
} from "./email";

const ENFORCER_INTERVAL_MS = 24 * 60 * 60 * 1000;

function getRenewalUrl(): string {
  const domain = process.env["REPLIT_DOMAINS"]?.split(",")[0]?.trim();
  return domain ? `https://${domain}/tenant-renewal` : "https://harperspreservehoa.replit.app/tenant-renewal";
}

/** Send pre-expiry warning emails to tenants expiring in ~30 days or ~7 days */
async function notifyExpiringTenants(): Promise<void> {
  const now = new Date();
  const renewalUrl = getRenewalUrl();

  // 1-day windows: leases expiring in exactly [N, N+1) days from now.
  // Keeping the window to 1 day prevents duplicate emails on successive daily runs.
  const windows = [
    { label: "30-day", days: 30, minDays: 30, maxDays: 31 },
    { label: "7-day", days: 7, minDays: 7, maxDays: 8 },
  ];

  for (const win of windows) {
    const from = new Date(now.getTime() + win.minDays * 24 * 60 * 60 * 1000);
    const to = new Date(now.getTime() + win.maxDays * 24 * 60 * 60 * 1000);

    const expiring = await db
      .select({
        id: residentsTable.id,
        firstName: residentsTable.firstName,
        lastName: residentsTable.lastName,
        email: residentsTable.email,
        leaseExpiresAt: residentsTable.leaseExpiresAt,
      })
      .from(residentsTable)
      .where(
        and(
          eq(residentsTable.residentType, "tenant"),
          isNull(residentsTable.archivedAt),
          isNotNull(residentsTable.leaseExpiresAt),
          gte(residentsTable.leaseExpiresAt, from),
          lte(residentsTable.leaseExpiresAt, to),
        ),
      );

    if (expiring.length === 0) continue;

    logger.info(
      { count: expiring.length, window: win.label },
      "lease-expiry-enforcer: sending pre-expiry warnings",
    );

    for (const tenant of expiring) {
      if (!tenant.email) {
        logger.warn(
          { residentId: tenant.id },
          "lease-expiry-enforcer: skipping pre-expiry email — resident has no email address",
        );
        continue;
      }
      try {
        await sendLeaseExpiringSoonEmail({
          to: tenant.email,
          name: `${tenant.firstName} ${tenant.lastName}`,
          expiresAt: tenant.leaseExpiresAt!,
          daysUntilExpiry: win.days,
          renewalUrl,
        });
      } catch (err) {
        logger.warn(
          { residentId: tenant.id, err },
          "lease-expiry-enforcer: pre-expiry email failed",
        );
      }
    }
  }
}

async function revokeExpiredTenants(): Promise<void> {
  const now = new Date();
  const renewalUrl = getRenewalUrl();

  const expiredTenants = await db
    .select({
      id: residentsTable.id,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      email: residentsTable.email,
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

      // Send revocation email (non-blocking)
      if (tenant.email) {
        void runBackgroundOperation("lease revocation email", () => sendLeaseRevokedEmail({
            to: tenant.email!,
            name: `${tenant.firstName} ${tenant.lastName}`,
            expiredOn: tenant.leaseExpiresAt!,
            renewalUrl,
          })).catch((err) =>
          logger.warn({ residentId: tenant.id, err }, "lease-expiry-enforcer: revocation email failed"),
        );
      }
    } catch (err) {
      logger.error({ residentId: tenant.id, err }, "lease-expiry-enforcer: failed to process expired tenant");
    }
  }
}

async function runNightlyCycle(): Promise<void> {
  await notifyExpiringTenants();
  await revokeExpiredTenants();
}

function scheduleNextMidnightRun(): void {
  const now = new Date();
  const nextMidnight = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0),
  );
  const msUntilMidnight = nextMidnight.getTime() - now.getTime();

  setTimeout(() => {
    void runBackgroundOperation("lease expiry enforcer cycle", runNightlyCycle).catch((err) =>
      logger.error({ err }, "lease-expiry-enforcer: midnight run error"),
    );
    setInterval(() => {
      void runBackgroundOperation("lease expiry enforcer cycle", runNightlyCycle).catch((err) =>
        logger.error({ err }, "lease-expiry-enforcer: interval run error"),
      );
    }, ENFORCER_INTERVAL_MS);
  }, msUntilMidnight);
}

/** Exposed for dev-mode testing only */
export async function runEnforcerCycleForTesting(): Promise<void> {
  await runBackgroundOperation("lease expiry enforcer dev cycle", runNightlyCycle);
}

export function startLeaseExpiryEnforcer(): void {
  logger.info("lease-expiry-enforcer: starting");
  void runBackgroundOperation("lease expiry enforcer cycle", runNightlyCycle).catch((err) =>
    logger.error({ err }, "lease-expiry-enforcer: startup run error"),
  );
  scheduleNextMidnightRun();
}
