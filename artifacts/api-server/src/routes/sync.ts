import { Router, type IRouter } from "express";
import { eq, or, and, inArray, sql, isNull, ne } from "drizzle-orm";
import { randomUUID } from "crypto";
import { db, residentsTable, unifiSitesTable, residentUnifiAccountsTable, accessPoliciesTable, residentAccessPoliciesTable } from "@workspace/db";
import { createSiteClient } from "../lib/unifi";
import { syncResidentFull } from "../lib/sync-engine";
import { logger } from "../lib/logger";

const router: IRouter = Router();

// ─── In-memory bulk sync job tracker (one job at a time) ─────────────────────
// Bulk sync runs entirely in the background so the HTTP response returns
// immediately — avoiding proxy timeouts on large communities.

export interface BulkSyncJob {
  id: string;
  force: boolean;
  startedAt: string;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  running: boolean;
  finishedAt?: string;
}

let activeJob: BulkSyncJob | null = null;

type ResidentRow = typeof residentsTable.$inferSelect;

async function runBulkSyncBackground(jobId: string, residents: ResidentRow[], siteIds?: number[]): Promise<void> {
  // Process one resident at a time to avoid flooding the UniFi console (each resident
  // triggers 5-10 API calls through the ngrok bridge; running many concurrently causes
  // the controller to become unresponsive). After every CHUNK_SIZE residents we pause
  // briefly to give the console a moment to breathe.
  const CHUNK_SIZE = 2;
  const INTER_RESIDENT_DELAY_MS = 2000;  // pause between each resident
  const INTER_CHUNK_DELAY_MS    = 10_000; // longer pause after every 10

  for (let i = 0; i < residents.length; i++) {
    if (!activeJob || activeJob.id !== jobId || !activeJob.running) break; // superseded or cancelled

    const resident = residents[i]!;
    let succeeded = false;
    try {
      const result = await syncResidentFull(resident.id, logger, siteIds);
      succeeded = result.success;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      await db
        .update(residentsTable)
        .set({ syncStatus: "error", syncError: message, syncedAt: new Date() })
        .where(eq(residentsTable.id, resident.id))
        .catch(() => {});
    }

    if (!activeJob || activeJob.id !== jobId || !activeJob.running) break; // superseded or cancelled
    activeJob.completed++;
    if (succeeded) {
      activeJob.succeeded++;
    } else {
      activeJob.failed++;
    }

    const isLastResident = i === residents.length - 1;
    if (!isLastResident) {
      const finishedChunk = (i + 1) % CHUNK_SIZE === 0;
      await new Promise((r) => setTimeout(r, finishedChunk ? INTER_CHUNK_DELAY_MS : INTER_RESIDENT_DELAY_MS));
    }
  }

  if (activeJob?.id === jobId) {
    activeJob.running = false;
    activeJob.finishedAt = new Date().toISOString();
    logger.info(
      { jobId, total: activeJob.total, succeeded: activeJob.succeeded, failed: activeJob.failed },
      "Bulk sync job complete",
    );
  }
}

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

// ─── GET /sync/residents/progress — poll live job state ──────────────────────

router.get("/sync/residents/progress", (_req, res): void => {
  res.json(
    activeJob ?? { running: false, total: 0, completed: 0, succeeded: 0, failed: 0 },
  );
});

// ─── DELETE /sync/residents — cancel the running bulk sync job ───────────────

router.delete("/sync/residents", (req, res): void => {
  if (!activeJob || !activeJob.running) {
    res.status(404).json({ error: "No sync job is currently running" });
    return;
  }
  // Mark stopped — the background loop checks activeJob.running and will break
  // on its next iteration (after the current resident finishes).
  activeJob.running = false;
  activeJob.finishedAt = new Date().toISOString();
  req.log.info(
    { jobId: activeJob.id, completed: activeJob.completed, total: activeJob.total },
    "Bulk sync cancelled by user",
  );
  res.json({ ...activeJob, cancelled: true });
});

// ─── POST /sync/residents — start background bulk sync (returns immediately) ──

router.post("/sync/residents", async (req, res): Promise<void> => {
  const force = req.query["force"] === "true" || req.query["force"] === "1";

  // Parse optional siteSlug filter — Express parses repeated params as string[]
  const rawSlug = req.query["siteSlug"];
  const slugFilter: string[] | null =
    rawSlug == null ? null
    : Array.isArray(rawSlug) ? (rawSlug as string[]).filter((s) => typeof s === "string")
    : typeof rawSlug === "string" ? [rawSlug]
    : null;

  // Parse optional residentIds from JSON body (for "sync selected" mode)
  const rawBodyIds = Array.isArray(req.body?.residentIds) ? (req.body.residentIds as unknown[]) : null;
  const residentIdFilter: number[] | null =
    rawBodyIds !== null
      ? rawBodyIds.filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0)
      : null;

  const allActiveSites = await db
    .select({ id: unifiSitesTable.id, slug: unifiSitesTable.slug })
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));

  // Validate and apply slug filter if provided
  let filteredSites = allActiveSites;
  if (slugFilter !== null && slugFilter.length > 0) {
    const unknownSlugs = slugFilter.filter((sl) => !allActiveSites.some((s) => s.slug === sl));
    if (unknownSlugs.length > 0) {
      res.status(400).json({ error: `Unknown or inactive site slugs: ${unknownSlugs.join(", ")}` });
      return;
    }
    filteredSites = allActiveSites.filter((s) => slugFilter.includes(s.slug));
    req.log.info({ slugFilter, filteredCount: filteredSites.length }, "Bulk sync restricted to selected sites");
  }

  const activeSiteIds = filteredSites.map((s) => s.id);

  // Build the pool of residents to operate on.
  //
  // Bulk sync (no explicit IDs) excludes self-registered residents (awaiting staff
  // review) to prevent accidental UniFi sync before approval.  Explicit per-resident
  // or "sync selected" operations are unaffected — staff have intentionally chosen
  // those residents and can sync them regardless of self-registered status.
  //
  // Tenants are included here; the sync engine enforces the leaseExpiresAt gate
  // and returns a descriptive error for tenants without an approved / non-expired lease.
  let allResidentIds: number[];
  if (residentIdFilter !== null && residentIdFilter.length > 0) {
    // Explicit selection — allow any non-archived resident the staff chose
    allResidentIds = (
      await db
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(and(isNull(residentsTable.archivedAt), inArray(residentsTable.id, residentIdFilter)))
    ).map((r) => r.id);
  } else {
    // Bulk mode — exclude self-registered (pending staff review) residents
    allResidentIds = (
      await db
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(and(isNull(residentsTable.archivedAt), ne(residentsTable.selfRegistered, true)))
    ).map((r) => r.id);
  }

  let needsSyncIds: number[];

  if (force || residentIdFilter !== null) {
    // Force mode (or selected-residents mode): reset the target residents + their
    // per-site accounts to pending so the sync engine re-creates/updates them.
    req.log.info(
      { residentCount: allResidentIds.length, force, selectedIds: residentIdFilter },
      residentIdFilter !== null ? "Sync selected: resetting chosen residents to pending" : "Force re-sync: resetting all residents to pending",
    );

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

    // Intersect with allResidentIds (non-archived) to ensure archived residents
    // are never queued even if their syncStatus is pending/error/not_synced
    const activeIdSet = new Set(allResidentIds);
    needsSyncIds = [...new Set([...globalPendingIds, ...perSiteFailedIds, ...missingRowIds])].filter(
      (id) => activeIdSet.has(id),
    );
  }

  const pendingResidents =
    needsSyncIds.length > 0
      ? await db.select().from(residentsTable).where(inArray(residentsTable.id, needsSyncIds))
      : [];

  // Reject if a job is already in progress
  if (activeJob?.running) {
    res.status(409).json({ error: "A bulk sync is already running", job: activeJob });
    return;
  }

  if (pendingResidents.length === 0) {
    res.json({ jobId: null, total: 0, running: false, alreadySynced: true });
    return;
  }

  // Create job and return immediately — sync runs in background to avoid proxy timeout
  const jobId = randomUUID();
  activeJob = {
    id: jobId,
    force,
    startedAt: new Date().toISOString(),
    total: pendingResidents.length,
    completed: 0,
    succeeded: 0,
    failed: 0,
    running: true,
  };

  req.log.info({ jobId, total: pendingResidents.length, force, slugFilter }, "Bulk sync job started");
  res.json({ jobId, total: pendingResidents.length, running: true });

  // Thread the site filter so each resident only syncs to the chosen sites
  const siteIdsFilter = slugFilter !== null && slugFilter.length > 0 ? activeSiteIds : undefined;

  // Fire-and-forget — never awaited so the HTTP response is already sent
  runBulkSyncBackground(jobId, pendingResidents, siteIdsFilter).catch((err) => {
    logger.error({ err, jobId }, "Bulk sync background job crashed");
    if (activeJob?.id === jobId) {
      activeJob.running = false;
      activeJob.finishedAt = new Date().toISOString();
    }
  });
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
