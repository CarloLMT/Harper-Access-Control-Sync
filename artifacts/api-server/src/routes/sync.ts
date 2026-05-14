import { Router, type IRouter } from "express";
import { eq, or, and, inArray } from "drizzle-orm";
import { db, residentsTable, unifiSitesTable, residentUnifiAccountsTable } from "@workspace/db";
import { syncResidentFull } from "../lib/sync-engine";

const router: IRouter = Router();

// ─── GET /sync/status — global + per-site counts ─────────────────────────────

router.get("/sync/status", async (_req, res): Promise<void> => {
  const residents = await db
    .select({ syncStatus: residentsTable.syncStatus, syncedAt: residentsTable.syncedAt })
    .from(residentsTable);

  const counts = { synced: 0, pending: 0, error: 0, notSynced: 0 };
  let lastSyncAt: Date | null = null;

  for (const r of residents) {
    if (r.syncStatus === "synced") counts.synced++;
    else if (r.syncStatus === "pending") counts.pending++;
    else if (r.syncStatus === "error") counts.error++;
    else counts.notSynced++;

    if (r.syncedAt && (!lastSyncAt || r.syncedAt > lastSyncAt)) {
      lastSyncAt = r.syncedAt;
    }
  }

  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true))
    .orderBy(unifiSitesTable.name);

  const siteStatuses = await Promise.all(
    sites.map(async (site) => {
      const accounts = await db
        .select({
          syncStatus: residentUnifiAccountsTable.syncStatus,
          syncedAt: residentUnifiAccountsTable.syncedAt,
        })
        .from(residentUnifiAccountsTable)
        .where(eq(residentUnifiAccountsTable.siteId, site.id));

      const siteCounts = { synced: 0, pending: 0, error: 0, notSynced: 0 };
      let siteLastSyncAt: Date | null = null;

      for (const a of accounts) {
        if (a.syncStatus === "synced") siteCounts.synced++;
        else if (a.syncStatus === "pending") siteCounts.pending++;
        else if (a.syncStatus === "error") siteCounts.error++;
        else siteCounts.notSynced++;

        if (a.syncedAt && (!siteLastSyncAt || a.syncedAt > siteLastSyncAt)) {
          siteLastSyncAt = a.syncedAt;
        }
      }

      const tokenConfigured = !!process.env[site.tokenEnvKey];

      return {
        siteId: site.id,
        siteName: site.name,
        siteSlug: site.slug,
        host: site.host,
        port: site.port,
        bridgeHost: site.bridgeHost ?? null,
        tokenConfigured,
        ...siteCounts,
        lastSyncAt: siteLastSyncAt,
      };
    }),
  );

  res.json({
    ...counts,
    unifiConnected: siteStatuses.some((s) => s.tokenConfigured),
    lastSyncAt,
    sites: siteStatuses,
  });
});

// ─── POST /sync/residents — bulk sync all residents with any unsynced site ───

router.post("/sync/residents", async (req, res): Promise<void> => {
  // Residents needing sync: global status is pending/error/not_synced OR any
  // per-site account for an active controller is still in error/not_synced/pending.
  // The second condition catches residents who succeeded at one site but failed at
  // another (global status would be "synced" but a site still needs attention).

  const activeSites = await db
    .select({ id: unifiSitesTable.id })
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));
  const activeSiteIds = activeSites.map((s) => s.id);

  const globalPendingRows = await db
    .select({ id: residentsTable.id })
    .from(residentsTable)
    .where(
      or(
        eq(residentsTable.syncStatus, "pending"),
        eq(residentsTable.syncStatus, "error"),
        eq(residentsTable.syncStatus, "not_synced"),
      ),
    );

  const perSiteFailedRows =
    activeSiteIds.length > 0
      ? await db
          .select({ residentId: residentUnifiAccountsTable.residentId })
          .from(residentUnifiAccountsTable)
          .where(
            and(
              inArray(residentUnifiAccountsTable.siteId, activeSiteIds),
              or(
                eq(residentUnifiAccountsTable.syncStatus, "error"),
                eq(residentUnifiAccountsTable.syncStatus, "not_synced"),
                eq(residentUnifiAccountsTable.syncStatus, "pending"),
              ),
            ),
          )
      : [];

  const allIds = [
    ...new Set([
      ...globalPendingRows.map((r) => r.id),
      ...perSiteFailedRows.map((a) => a.residentId),
    ]),
  ];

  const pending =
    allIds.length > 0
      ? await db.select().from(residentsTable).where(inArray(residentsTable.id, allIds))
      : [];

  const results = [];
  let succeeded = 0;
  let failed = 0;

  for (const resident of pending) {
    try {
      const result = await syncResidentFull(resident.id, req.log);
      results.push({
        success: result.success,
        residentId: result.residentId,
        unifiUserId: result.unifiUserId,
        message: result.message,
        syncedAt: result.syncedAt,
      });
      if (result.success) succeeded++;
      else failed++;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      const syncedAt = new Date();
      await db
        .update(residentsTable)
        .set({ syncStatus: "error", syncError: message, syncedAt })
        .where(eq(residentsTable.id, resident.id));
      results.push({ success: false, residentId: resident.id, unifiUserId: null, message, syncedAt });
      failed++;
    }
  }

  res.json({ total: pending.length, succeeded, failed, results });
});

// ─── Legacy LDAP/bridge pass-through endpoints (kept for backward compat) ────

router.post("/sync/ldap-refresh", async (_req, res): Promise<void> => {
  res.status(410).json({
    ok: false,
    message: "LDAP sync has been replaced by the direct UniFi Access API sync engine.",
  });
});

router.get("/sync/ldap-status", async (_req, res): Promise<void> => {
  res.status(410).json({
    ok: false,
    message: "LDAP sync has been replaced by the direct UniFi Access API sync engine.",
  });
});

router.get("/sync/ldap-logs", async (_req, res): Promise<void> => {
  res.status(410).json({
    ok: false,
    message: "LDAP sync has been replaced by the direct UniFi Access API sync engine.",
  });
});

router.get("/sync/unifi-policies", async (_req, res): Promise<void> => {
  res.status(503).json({ error: "Use /sites/:id/test to verify individual site connections." });
});

router.get("/sync/download/:script", async (req, res): Promise<void> => {
  const { readFileSync } = await import("fs");
  const { resolve } = await import("path");
  const allowed: Record<string, string> = {
    bridge: resolve(process.cwd(), "../../scripts/unifi-proxy/start.js"),
  };
  const filePath = allowed[req.params.script];
  if (!filePath) {
    res.status(404).json({ error: "Unknown script" });
    return;
  }
  try {
    const content = readFileSync(filePath, "utf8");
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="start.js"`);
    res.send(content);
  } catch {
    res.status(500).json({ error: "Could not read file" });
  }
});

export default router;
