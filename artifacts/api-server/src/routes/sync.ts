import { Router, type IRouter } from "express";
import { eq, or, and, inArray, sql } from "drizzle-orm";
import { db, residentsTable, unifiSitesTable, residentUnifiAccountsTable, accessPoliciesTable, residentAccessPoliciesTable } from "@workspace/db";
import { createSiteClient } from "../lib/unifi";
import { syncResidentFull } from "../lib/sync-engine";

const router: IRouter = Router();

// ─── GET /sync/status — global + per-site counts ─────────────────────────────

router.get("/sync/status", async (_req, res): Promise<void> => {
  const allResidents = await db
    .select({ id: residentsTable.id, syncStatus: residentsTable.syncStatus, syncedAt: residentsTable.syncedAt })
    .from(residentsTable);

  const totalResidents = allResidents.length;
  const globalCounts = { synced: 0, pending: 0, error: 0, notSynced: 0 };
  let lastSyncAt: Date | null = null;

  for (const r of allResidents) {
    if (r.syncStatus === "synced") globalCounts.synced++;
    else if (r.syncStatus === "pending") globalCounts.pending++;
    else if (r.syncStatus === "error") globalCounts.error++;
    else globalCounts.notSynced++;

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
          residentId: residentUnifiAccountsTable.residentId,
          syncStatus: residentUnifiAccountsTable.syncStatus,
          syncedAt: residentUnifiAccountsTable.syncedAt,
        })
        .from(residentUnifiAccountsTable)
        .where(eq(residentUnifiAccountsTable.siteId, site.id));

      // Residents with no account row for this site are not_synced
      const accountedResidentIds = new Set(accounts.map((a) => a.residentId));
      const missingCount = allResidents.filter((r) => !accountedResidentIds.has(r.id)).length;

      const siteCounts = { synced: 0, pending: 0, error: 0, notSynced: missingCount };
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
    ...globalCounts,
    unifiConnected: siteStatuses.some((s) => s.tokenConfigured),
    lastSyncAt,
    sites: siteStatuses,
  });
});

// ─── POST /sync/residents — bulk sync all residents with any unsynced site ───

router.post("/sync/residents", async (req, res): Promise<void> => {
  const force = req.query["force"] === "true" || req.query["force"] === "1";

  const activeSites = await db
    .select({ id: unifiSitesTable.id })
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));
  const activeSiteIds = activeSites.map((s) => s.id);

  const allResidentIds = (await db.select({ id: residentsTable.id }).from(residentsTable)).map((r) => r.id);

  let needsSyncIds: number[];

  if (force) {
    // Force mode: reset every resident + per-site account to pending so the
    // full sync engine re-creates/updates them in UniFi from scratch. This is
    // the recovery path when residents show "Synced" in the UI but are not
    // actually present in UniFi (e.g. after a fresh production deployment).
    req.log.info({ residentCount: allResidentIds.length }, "Force re-sync: resetting all residents to pending");

    if (allResidentIds.length > 0) {
      await db
        .update(residentsTable)
        .set({ syncStatus: "pending", syncError: null })
        .where(inArray(residentsTable.id, allResidentIds));

      await db
        .update(residentUnifiAccountsTable)
        .set({ syncStatus: "pending", unifiUserId: null })
        .where(inArray(residentUnifiAccountsTable.residentId, allResidentIds));
    }

    needsSyncIds = [...allResidentIds];
  } else {
    // Normal mode: only sync residents that need it.
    // A resident needs syncing if ANY of these is true:
    //   (a) their global syncStatus is pending/error/not_synced
    //   (b) they have a per-site account row with status error/not_synced/pending
    //   (c) they have NO per-site account row for one or more active sites

    // (a) Globally pending/error/not_synced
    const globalPendingIds = (
      await db
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(
          or(
            eq(residentsTable.syncStatus, "pending"),
            eq(residentsTable.syncStatus, "error"),
            eq(residentsTable.syncStatus, "not_synced"),
          ),
        )
    ).map((r) => r.id);

    // (b) Per-site error/not_synced/pending rows
    const perSiteFailedIds =
      activeSiteIds.length > 0
        ? (
            await db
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
          ).map((a) => a.residentId)
        : [];

    // (c) Residents missing a row for at least one active site
    const missingRowIds: number[] = [];
    for (const siteId of activeSiteIds) {
      const accountedIds = (
        await db
          .select({ residentId: residentUnifiAccountsTable.residentId })
          .from(residentUnifiAccountsTable)
          .where(eq(residentUnifiAccountsTable.siteId, siteId))
      ).map((a) => a.residentId);

      const accountedSet = new Set(accountedIds);
      const missing = allResidentIds.filter((id) => !accountedSet.has(id));
      missingRowIds.push(...missing);
    }

    needsSyncIds = [...new Set([...globalPendingIds, ...perSiteFailedIds, ...missingRowIds])];
  }

  const pendingResidents =
    needsSyncIds.length > 0
      ? await db.select().from(residentsTable).where(inArray(residentsTable.id, needsSyncIds))
      : [];

  const BATCH_SIZE = 10;
  const allSettled: { success: boolean; residentId: number; unifiUserId: string | null; message: string; syncedAt: Date; siteResults: unknown[] }[] = [];

  for (let i = 0; i < pendingResidents.length; i += BATCH_SIZE) {
    const batch = pendingResidents.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.allSettled(batch.map((r) => syncResidentFull(r.id, req.log)));
    for (let j = 0; j < batchResults.length; j++) {
      const settled = batchResults[j];
      if (settled.status === "fulfilled") {
        const result = settled.value;
        allSettled.push({ success: result.success, residentId: result.residentId, unifiUserId: result.unifiUserId, message: result.message, syncedAt: result.syncedAt, siteResults: result.siteResults });
      } else {
        const resident = batch[j];
        const message = settled.reason instanceof Error ? settled.reason.message : "Unknown error";
        const syncedAt = new Date();
        await db
          .update(residentsTable)
          .set({ syncStatus: "error", syncError: message, syncedAt })
          .where(eq(residentsTable.id, resident.id));
        allSettled.push({ success: false, residentId: resident.id, unifiUserId: null, message, syncedAt, siteResults: [] });
      }
    }
  }

  const succeeded = allSettled.filter((r) => r.success).length;
  const failed = allSettled.filter((r) => !r.success).length;

  res.json({ total: pendingResidents.length, succeeded, failed, results: allSettled });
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

router.get("/sync/unifi-policies", async (req, res): Promise<void> => {
  // Fetch policies from all active sites that have a token configured, then
  // deduplicate by policy ID (UniFi policy IDs are cluster-wide on a given site).
  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));

  const seenIds = new Set<string>();
  const policies: { id: string; name: string; siteSlug: string }[] = [];

  await Promise.allSettled(
    sites.map(async (site) => {
      const token = process.env[site.tokenEnvKey];
      if (!token) return;
      try {
        const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
        const sitePolicies = await client.fetchPolicies();
        for (const p of sitePolicies) {
          if (!seenIds.has(p.id)) {
            seenIds.add(p.id);
            policies.push({ ...p, siteSlug: site.slug });
          }
        }
      } catch (err) {
        req.log.warn({ site: site.slug, err }, "Could not fetch UniFi policies from site (non-fatal)");
      }
    }),
  );

  res.json(policies);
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

// ─── TEMPORARY: one-shot cleanup for duplicate policy id=14 ──────────────────
// Remove this entire block after running once in production.
router.post("/sync/admin/cleanup-duplicate-policy", async (req, res): Promise<void> => {
  const secret = req.headers["x-admin-secret"];
  if (!secret || secret !== "harpers-cleanup-v1-2025") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  try {
    // 1. Migrate assignments from ghost id=14 → canonical id=19 (skip duplicates)
    const migrated = await db.execute(sql`
      INSERT INTO resident_access_policies (resident_id, policy_id)
      SELECT resident_id, 19
      FROM resident_access_policies
      WHERE policy_id = 14
        AND resident_id NOT IN (
          SELECT resident_id FROM resident_access_policies WHERE policy_id = 19
        )
    `);
    // 2. Delete all assignments to ghost id=14
    await db.delete(residentAccessPoliciesTable)
      .where(eq(residentAccessPoliciesTable.policyId, 14));
    // 3. Delete ghost policy id=14
    await db.delete(accessPoliciesTable)
      .where(eq(accessPoliciesTable.id, 14));
    // 4. Mark all residents with policy 19 as pending
    const affected = await db
      .selectDistinct({ id: residentAccessPoliciesTable.residentId })
      .from(residentAccessPoliciesTable)
      .where(eq(residentAccessPoliciesTable.policyId, 19));
    if (affected.length > 0) {
      await db.update(residentsTable)
        .set({ syncStatus: "pending" })
        .where(inArray(residentsTable.id, affected.map(r => r.id)));
    }
    req.log.info({ migrated: migrated.rowCount, markedPending: affected.length }, "Duplicate policy cleanup complete");
    res.json({ ok: true, migrated: migrated.rowCount, markedPending: affected.length });
  } catch (err) {
    req.log.error({ err }, "Cleanup failed");
    res.status(500).json({ error: String(err) });
  }
});

export default router;
