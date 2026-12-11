import { acquireBulkOperationLock, type BulkOperationRelease } from "../lib/bulk-operation-lock";
import { runBackgroundOperation } from "../lib/dev-maintenance";
import { Router, type IRouter } from "express";
import { eq, or, and, inArray, sql, isNull, isNotNull, ne, like, gte, gt, lt, asc } from "drizzle-orm";
import { randomUUID } from "crypto";
import { ZipArchive } from "archiver";
import {
  db,
  residentsTable,
  vehiclesTable,
  activityLogsTable,
  unifiSitesTable,
  residentUnifiAccountsTable,
  accessPoliciesTable,
  residentAccessPoliciesTable,
  syncBatchesTable,
  syncBatchMembersTable,
  syncSessionsTable,
  consoleVerificationRunsTable,
} from "@workspace/db";
import { createSiteClient, siteRequest } from "../lib/unifi";
import { syncResidentFull, type SiteSyncOutcome } from "../lib/sync-engine";
import { SyncRunInventory } from "../lib/sync-run-inventory";
import { logger } from "../lib/logger";
import {
  createSyncProgressTracker,
  targetedSiteSyncSucceeded,
  type SyncProgressSite,
} from "../lib/sync-progress";
import {
  hasActiveConsoleVerification,
  isConsoleVerificationStale,
  latestRunForSite,
  resultsForRun,
  startConsoleVerificationRun,
} from "../lib/console-verification";
import {
  EAST_GATE_SLUG,
  ExclusiveStartGuard,
  getEastGateCatchUpStatus,
  planEastGateCatchUpBatches,
  recordCatchUpRecheckSkip,
  validateEastGateCatchUpSelection,
} from "../lib/east-gate-catch-up";
import {
  createSyncSessionReport,
  finalizeSyncSessionReport,
  recordSyncSessionAttempt,
  recordSyncSessionNotAttempted,
  selectFailedSyncSessionResults,
  summarizeSyncSessionReport,
  type SyncSessionReport,
} from "../lib/sync-session-report";
import {
  GetConsoleVerificationResponse,
  GetConsoleVerificationResultsParams,
  GetConsoleVerificationResultsQueryParams,
  GetConsoleVerificationResultsResponse,
  GetSyncSessionParams,
  GetSyncSessionResponse,
  ListSyncSessionsQueryParams,
  ListSyncSessionsResponse,
  RetryFailedSyncSessionResidentsBody,
  RetryFailedSyncSessionResidentsParams,
  RetryFailedSyncSessionResidentsResponse,
  StartConsoleVerificationParams,
} from "@workspace/api-zod";
import { isBuiltinAdmin } from "../lib/admin-access";
import { pendingRegistrationCondition } from "../lib/pending-registration";
import { buildIntercomReport, reportCsv, reportWorksheet, type LinkedAccount } from "../lib/intercom-read-only-report";

const router: IRouter = Router();

async function readIntercomReport() {
  const sites = await db.select({ id: unifiSitesTable.id, slug: unifiSitesTable.slug, name: unifiSitesTable.name })
    .from(unifiSitesTable).where(inArray(unifiSitesTable.slug, ["east-gate-nvr", "west-gate-nvr"]));
  if (sites.length !== 2) throw new Error("East and West Gate NVR sites must both be configured");
  const links = await db.select({
    siteId: residentUnifiAccountsTable.siteId,
    residentId: residentsTable.id,
    firstName: residentsTable.firstName,
    lastName: residentsTable.lastName,
    address: residentsTable.address,
    archivedAt: residentsTable.archivedAt,
    mergedInto: residentsTable.mergedInto,
    unifiUserId: residentUnifiAccountsTable.unifiUserId,
  }).from(residentUnifiAccountsTable)
    .innerJoin(residentsTable, eq(residentUnifiAccountsTable.residentId, residentsTable.id))
    .where(inArray(residentUnifiAccountsTable.siteId, sites.map(site => site.id)));
  const accounts: LinkedAccount[] = links.map(link => ({
    ...link, siteSlug: sites.find(site => site.id === link.siteId)!.slug,
    siteName: sites.find(site => site.id === link.siteId)!.name,
  }));
  return {
    generatedAt: new Date().toISOString(),
    source: "Local Resident ID to UniFi user links only. No live controller read. Directory membership and invitation status cannot be verified by the documented Access API.",
    sites: buildIntercomReport(sites, accounts),
  };
}

router.get("/sync/intercom/report", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!isBuiltinAdmin(req.authUser)) {
    res.status(req.authUser ? 403 : 401).json({ error: "Admin access required" });
    return;
  }
  try {
    res.json(await readIntercomReport());
  } catch (error) {
    req.log.error({ err: error }, "Failed to load local intercom report");
    res.status(500).json({ error: "Could not generate intercom report" });
  }
});

router.get("/sync/intercom/report/export", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!isBuiltinAdmin(req.authUser)) {
    res.status(req.authUser ? 403 : 401).json({ error: "Admin access required" });
    return;
  }
  const format = req.query.format;
  if (format !== "csv" && format !== "xlsx") {
    res.status(400).json({ error: "Choose CSV or XLSX" });
    return;
  }
  try {
    const report = await readIntercomReport();
    if (format === "csv") {
      const site = report.sites.find(item => item.siteSlug === req.query.site);
      if (!site) {
        res.status(400).json({ error: "Select East or West Gate NVR" });
        return;
      }
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="intercom-${site.siteSlug}.csv"`);
      res.send(reportCsv(site));
      return;
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="intercom-east-west-report.xlsx"');
    const zip = new ZipArchive({ zlib: { level: 6 } });
    zip.on("error", error => {
      req.log.error({ err: error }, "Intercom workbook archive failed");
      res.destroy(error);
    });
    zip.pipe(res);
    zip.append('<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '</Types>', { name: "[Content_Types].xml" });
    zip.append('<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>', { name: "_rels/.rels" });
    zip.append('<?xml version="1.0" encoding="UTF-8"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="East Gate NVR" sheetId="1" r:id="rId1"/>' +
      '<sheet name="West Gate NVR" sheetId="2" r:id="rId2"/></sheets></workbook>', { name: "xl/workbook.xml" });
    zip.append('<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '</Relationships>', { name: "xl/_rels/workbook.xml.rels" });
    for (const [index, slug] of ["east-gate-nvr", "west-gate-nvr"].entries()) {
      zip.append(reportWorksheet(report.sites.find(site => site.siteSlug === slug)!), {
        name: `xl/worksheets/sheet${index + 1}.xml`,
      });
    }
    await zip.finalize();
  } catch (error) {
    req.log.error({ err: error }, "Failed to export intercom report");
    if (!res.headersSent) res.status(500).json({ error: "Could not export intercom report" });
    else res.destroy();
  }
});

// ─── In-memory bulk sync job tracker (one job at a time) ─────────────────────
// Bulk sync runs entirely in the background so the HTTP response returns
// immediately — avoiding proxy timeouts on large communities.

export interface BulkSyncJob {
  id: string;
  force: boolean;
  startedAt: string;
  status: "running" | "completed" | "stopped" | "failed";
  stopRequested: boolean;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  running: boolean;
  sites: SyncProgressSite[];
  finishedAt?: string;
  batchId?: string;
  batchIds?: string[];
  lastError?: string;
  catchUp?: boolean;
}

let activeJob: BulkSyncJob | null = null;
let releaseBulkOperation: BulkOperationRelease | null = null;
const startGuard = new ExclusiveStartGuard();

type ResidentRow = typeof residentsTable.$inferSelect;

async function reserveBulkSyncStart(
  res: { status: (code: number) => { json: (body: unknown) => unknown } },
): Promise<(() => void) | null> {
  if (activeJob?.running) {
    res.status(409).json({ error: "A bulk sync is already starting or running" });
    return null;
  }
  const release = startGuard.tryAcquire();
  if (!release) {
    res.status(409).json({ error: "A bulk sync is already starting or running" });
    return null;
  }
  // Keep this second check: another start can have published activeJob before
  // releasing its short database-start reservation.
  if (activeJob?.running) {
    release();
    res.status(409).json({ error: "A bulk sync is already starting or running" });
    return null;
  }
  try {
    releaseBulkOperation = await acquireBulkOperationLock();
  } catch {
    release();
    res.status(409).json({ error: "A full sync or plate-only job is already running" });
    return null;
  }
  return () => {
    release();
    if (!activeJob?.running) void finishBulkOperation();
  };
}

async function finishBulkOperation(): Promise<void> {
  const release = releaseBulkOperation;
  releaseBulkOperation = null;
  if (release) await release();
}

async function persistSyncSession(job: BulkSyncJob, report: SyncSessionReport): Promise<void> {
  const finishedAt = job.finishedAt ? new Date(job.finishedAt) : null;
  const [saved] = await db
    .update(syncSessionsTable)
    .set({
      status: job.status,
      report: report as unknown as Record<string, unknown>,
      finishedAt,
      updatedAt: new Date(),
    })
    .where(eq(syncSessionsTable.id, job.id))
    .returning({ id: syncSessionsTable.id });
  if (!saved) throw new Error(`Sync session ${job.id} could not be persisted`);
}

function handleBulkSyncBackgroundCrash(jobId: string, err: unknown, logMessage: string): void {
  logger.error({ err, jobId }, logMessage);
  if (activeJob?.id !== jobId) return;
  activeJob.running = false;
  void finishBulkOperation();
  activeJob.status = "failed";
  activeJob.lastError = err instanceof Error ? err.message : "Unknown error";
  activeJob.finishedAt = new Date().toISOString();
  for (const site of activeJob.sites) {
    if (site.completed < site.total) {
      site.status = "stopped";
      site.lastError = activeJob.lastError;
    }
  }
}

async function runBulkSyncBackground(
  jobId: string,
  residents: ResidentRow[],
  report: SyncSessionReport,
  siteIds?: number[],
  siteIdsByResidentId?: Map<number, number[]>,
): Promise<void> {
  // Process one resident at a time to avoid flooding the UniFi console (each resident
  // triggers 5-10 API calls through the ngrok bridge; running many concurrently causes
  // the controller to become unresponsive). After every CHUNK_SIZE residents we pause
  // briefly to give the console a moment to breathe.
  const CHUNK_SIZE = 10;
  const INTER_RESIDENT_DELAY_MS = 250;  // small pacing delay between residents
  const INTER_CHUNK_DELAY_MS    = 2_000; // brief cooldown after every 10

  const jobAtStart = activeJob?.id === jobId ? activeJob : null;
  const progress = jobAtStart ? createSyncProgressTracker(jobAtStart.sites) : null;
  // Each gate is read completely once for this run, not once per resident.
  const runInventory = new SyncRunInventory();

  try {
    for (let i = 0; i < residents.length; i++) {
      const job = activeJob;
      if (!job || job.id !== jobId || !job.running || job.stopRequested) break;
      if (!releaseBulkOperation) throw new Error("Bulk sync lock was lost");
      await releaseBulkOperation.assertHeld();

      const resident = residents[i]!;
      const residentSiteIds = siteIdsByResidentId?.get(resident.id) ?? siteIds;
      const residentTargetSites = residentSiteIds
        ? job.sites.filter((site) => residentSiteIds.includes(site.siteId))
        : job.sites;
      const residentName = `${resident.firstName} ${resident.lastName}`;
      const observedOutcomes: SiteSyncOutcome[] = [];
      const observer = {
        onSiteStart: ({ siteId }: { siteId: number }) => progress?.start(siteId, residentName),
        onSiteComplete: ({
          residentId,
          outcome,
        }: {
          residentId: number;
          outcome: SiteSyncOutcome;
        }) => {
          observedOutcomes.push(outcome);
          progress?.complete(residentId, outcome);
        },
      };

      if (job.catchUp) {
        const current = await getEastGateCatchUpStatus([resident.id]);
        const currentRow = current.rows.find((row) => row.id === resident.id);
        if (!current.sitesAvailable || !currentRow?.eligible) {
          const reason = !current.sitesAvailable
            ? "East Gate or West Gate is no longer active"
            : currentRow?.blockedReason ?? "Resident no longer differs between West Gate and East Gate";
          for (const site of residentTargetSites) progress?.skip(resident.id, site.siteId, reason);
          recordCatchUpRecheckSkip(job, reason);
          recordSyncSessionNotAttempted(report, resident.id, reason);
          await persistSyncSession(job, report);
          continue;
        }
      }

      let result: Awaited<ReturnType<typeof syncResidentFull>> | null = null;
      let thrownMessage: string | null = null;
      try {
        result = await syncResidentFull(resident.id, logger, residentSiteIds, observer, runInventory);
      } catch (err) {
        thrownMessage = err instanceof Error ? err.message : "Unknown error";
        await db
          .update(residentsTable)
          .set({ syncStatus: "error", syncError: thrownMessage, syncedAt: new Date() })
          .where(eq(residentsTable.id, resident.id))
          .catch(() => {});
      }

      // A prevalidation return/throw has no siteResults because no console was
      // called.  Record that explicitly rather than manufacturing failures.
      const targetedOutcomes = result?.siteResults ?? observedOutcomes;
      const attemptedSiteIds = new Set(targetedOutcomes.map((outcome) => outcome.siteId));
      const skipReason = thrownMessage ?? result?.message ?? "Sync was not attempted";
      for (const site of residentTargetSites) {
        if (!attemptedSiteIds.has(site.siteId)) {
          progress?.skip(resident.id, site.siteId, skipReason);
        }
      }

      // The aggregate is intentionally based only on the sites targeted by
      // this job, not ResidentSyncResult.success (which reflects all active
      // sites when a retry is restricted to a subset).
      const succeeded = thrownMessage === null && targetedSiteSyncSucceeded(
        residentTargetSites.map((site) => site.siteId),
        targetedOutcomes,
      );
      job.completed++;
      if (succeeded) job.succeeded++;
      else job.failed++;
      recordSyncSessionAttempt(
        report,
        resident.id,
        succeeded,
        succeeded ? null : thrownMessage ?? result?.message ?? "Sync failed",
        targetedOutcomes,
      );
      await persistSyncSession(job, report);

      const isLastResident = i === residents.length - 1;
      if (!isLastResident && !job.stopRequested) {
        const finishedChunk = (i + 1) % CHUNK_SIZE === 0;
        await new Promise((r) => setTimeout(r, finishedChunk ? INTER_CHUNK_DELAY_MS : INTER_RESIDENT_DELAY_MS));
      }
    }

    if (activeJob?.id === jobId) {
      const job = activeJob;
      job.status = job.stopRequested ? "stopped" : "completed";
      job.finishedAt = new Date().toISOString();
      finalizeSyncSessionReport(
        report,
        job.stopRequested ? "Not attempted because staff stopped the sync" : "Sync was not attempted",
      );
      progress?.finalize();
      const batchIds = job.batchIds ?? (job.batchId ? [job.batchId] : []);
      if (batchIds.length > 0) {
        await db
          .update(syncBatchesTable)
          .set({ status: job.stopRequested ? "cancelled" : "completed", finishedAt: new Date() })
          .where(inArray(syncBatchesTable.id, batchIds));
      }
      await persistSyncSession(job, report);
      job.running = false;
      await finishBulkOperation();
      logger.info(
        { jobId, total: job.total, succeeded: job.succeeded, failed: job.failed, status: job.status },
        "Bulk sync job complete",
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    if (activeJob?.id === jobId) {
      const job = activeJob;
      job.status = "failed";
      job.lastError = message;
      job.finishedAt = new Date().toISOString();
      finalizeSyncSessionReport(report, `Not attempted because the sync job failed: ${message}`);
      progress?.finalize();
      for (const site of job.sites) {
        if (site.completed < site.total) {
          site.status = "stopped";
          site.lastError = message;
        } else {
          site.status = "completed";
        }
      }
      const batchIds = job.batchIds ?? (job.batchId ? [job.batchId] : []);
      if (batchIds.length > 0) {
        await db
          .update(syncBatchesTable)
          .set({ status: "failed", finishedAt: new Date() })
          .where(inArray(syncBatchesTable.id, batchIds));
      }
      await persistSyncSession(job, report);
      job.running = false;
      await finishBulkOperation();
    }
    throw err;
  }
}

function createSyncBatchId(now = new Date()): string {
  const stamp = now.toISOString().replace(/\D/g, "").slice(0, 14);
  return `SYNC-${stamp}-${randomUUID().slice(0, 4).toUpperCase()}`;
}

router.get("/sync/batches", async (_req, res): Promise<void> => {
  const batches = await db
    .select({
      id: syncBatchesTable.id,
      status: syncBatchesTable.status,
      siteSlugs: syncBatchesTable.siteSlugs,
      residentCount: sql<number>`count(${syncBatchMembersTable.residentId})::int`,
      createdAt: syncBatchesTable.createdAt,
      finishedAt: syncBatchesTable.finishedAt,
    })
    .from(syncBatchesTable)
    .leftJoin(syncBatchMembersTable, eq(syncBatchMembersTable.batchId, syncBatchesTable.id))
    .groupBy(syncBatchesTable.id)
    .orderBy(sql`${syncBatchesTable.createdAt} desc`);
  res.json(batches);
});

router.get("/sync/sessions", async (req, res): Promise<void> => {
  const query = ListSyncSessionsQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: query.error.message });
    return;
  }
  const siteSlug = query.data.siteSlug;
  const rows = await db
    .select()
    .from(syncSessionsTable)
    .where(siteSlug ? sql`${syncSessionsTable.siteSlugs} @> ARRAY[${siteSlug}]::text[]` : undefined)
    .orderBy(sql`${syncSessionsTable.startedAt} desc`)
    .limit(20);
  res.json(ListSyncSessionsResponse.parse(rows.map((row) => ({
    id: row.id,
    status: row.status,
    ...summarizeSyncSessionReport(row.report as unknown as SyncSessionReport),
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
    siteSlugs: row.siteSlugs,
  }))));
});

router.get("/sync/sessions/:id", async (req, res): Promise<void> => {
  const params = GetSyncSessionParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [row] = await db.select().from(syncSessionsTable).where(eq(syncSessionsTable.id, params.data.id));
  if (!row) {
    res.status(404).json({ error: "Sync session not found" });
    return;
  }
  const report = row.report as unknown as SyncSessionReport;
  res.json(GetSyncSessionResponse.parse({
    id: row.id,
    status: row.status,
    ...summarizeSyncSessionReport(report),
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
    siteSlugs: row.siteSlugs,
    results: report.results,
  }));
});

router.post("/sync/sessions/:id/retry-failed", async (req, res): Promise<void> => {
  const parsedParams = RetryFailedSyncSessionResidentsParams.safeParse(req.params);
  const parsedBody = RetryFailedSyncSessionResidentsBody.safeParse(req.body);
  const sessionId = parsedParams.success ? parsedParams.data.id : null;
  const rawIds = parsedBody.success ? parsedBody.data.residentIds : null;
  const bodyKeys = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? Object.keys(req.body)
    : [];
  if (
    sessionId === null ||
    sessionId.length === 0 ||
    Object.keys(req.query).length > 0 ||
    bodyKeys.length !== 1 ||
    bodyKeys[0] !== "residentIds" ||
    !Array.isArray(rawIds) ||
    rawIds.length === 0 ||
    rawIds.some((id) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) ||
    new Set(rawIds).size !== rawIds.length
  ) {
    res.status(400).json({ error: "residentIds must be a nonempty array of unique positive safe integers" });
    return;
  }
  const residentIds = rawIds as number[];
  const releaseStartReservation = await reserveBulkSyncStart(res);
  if (!releaseStartReservation) return;

  try {
    const [source] = await db.select().from(syncSessionsTable).where(eq(syncSessionsTable.id, sessionId));
    if (!source) {
      res.status(404).json({ error: "Sync session not found" });
      return;
    }
    if (source.status === "running") {
      res.status(400).json({ error: "Only terminal sync sessions can be retried" });
      return;
    }

    const sourceReport = source.report as unknown as SyncSessionReport;
    const selection = selectFailedSyncSessionResults(sourceReport, source.siteSlugs, residentIds);
    if ("error" in selection) {
      res.status(400).json(selection);
      return;
    }
    const emptyTargetIds = residentIds.filter(
      (residentId) => (selection.targetSiteSlugsByResidentId.get(residentId)?.length ?? 0) === 0,
    );
    if (emptyTargetIds.length > 0) {
      res.status(409).json({
        error: "Selected residents have no failed or missing site outcome to retry",
        residentIds: emptyTargetIds,
      });
      return;
    }

    // Reports predating catchUp provenance are treated conservatively: an
    // East-only source is still subject to catch-up restrictions.
    const catchUp = sourceReport.catchUp
      ?? (source.siteSlugs.length === 1 && source.siteSlugs[0] === EAST_GATE_SLUG);
    const targetSlugs = [...new Set(
      [...selection.targetSiteSlugsByResidentId.values()].flat(),
    )];
    if (catchUp && (targetSlugs.length !== 1 || targetSlugs[0] !== EAST_GATE_SLUG)) {
      res.status(409).json({ error: "Catch-up retries must target East Gate only" });
      return;
    }

    const sites = targetSlugs.length
      ? await db
          .select({ id: unifiSitesTable.id, name: unifiSitesTable.name, slug: unifiSitesTable.slug })
          .from(unifiSitesTable)
          .where(and(eq(unifiSitesTable.isActive, true), inArray(unifiSitesTable.slug, targetSlugs)))
      : [];
    const foundSlugs = new Set(sites.map((site) => site.slug));
    const staleSiteSlugs = targetSlugs.filter((slug) => !foundSlugs.has(slug));
    if (staleSiteSlugs.length > 0) {
      res.status(409).json({ error: `Saved report sites are no longer active: ${staleSiteSlugs.join(", ")}` });
      return;
    }

    const now = new Date();
    const eligibleResidents = await db
      .select()
      .from(residentsTable)
      .where(and(
        inArray(residentsTable.id, residentIds),
        isNull(residentsTable.archivedAt),
        ne(residentsTable.selfRegistered, true),
        or(
          isNull(residentsTable.residentType),
          ne(residentsTable.residentType, "tenant"),
          and(
            isNotNull(residentsTable.leaseExpiresAt),
            gt(residentsTable.leaseExpiresAt, now),
            sql`exists (
              select 1 from tenant_registrations tr
              where tr.resident_id = ${residentsTable.id}
                and tr.is_latest = true and tr.status = 'approved'
            )`,
          ),
        ),
      ));
    const eligibleIds = new Set(eligibleResidents.map((resident) => resident.id));
    const staleResidentIds = residentIds.filter((residentId) => !eligibleIds.has(residentId));
    if (staleResidentIds.length > 0) {
      res.status(409).json({
        error: "Selection contains residents who are missing or no longer eligible to sync",
        residentIds: staleResidentIds,
      });
      return;
    }

    if (catchUp) {
      const current = await getEastGateCatchUpStatus(residentIds);
      const rows = new Map(current.rows.map((row) => [row.id, row]));
      const staleIds = residentIds.filter((residentId) => !rows.get(residentId)?.eligible);
      if (!current.sitesAvailable || staleIds.length > 0) {
        res.status(409).json({
          error: "Catch-up selection is stale or no longer has a West/East discrepancy",
          ...(staleIds.length ? { residentIds: staleIds } : {}),
        });
        return;
      }
    }
    if (await hasActiveConsoleVerification()) {
      res.status(409).json({ error: "A read-only console verification scan is running; wait for it before bulk sync" });
      return;
    }
    // The reservation serializes this final check with every other bulk start.
    if (activeJob?.running) {
      res.status(409).json({ error: "A bulk sync is already starting or running" });
      return;
    }

    const members = await db
      .select({ residentId: syncBatchMembersTable.residentId, batchId: syncBatchMembersTable.batchId })
      .from(syncBatchMembersTable)
      .where(inArray(syncBatchMembersTable.residentId, residentIds));
    const batchPlan = planEastGateCatchUpBatches(residentIds, members, createSyncBatchId);
    if (batchPlan.createdBatchId) {
      await db.transaction(async (tx) => {
        await tx.insert(syncBatchesTable).values({
          id: batchPlan.createdBatchId!,
          status: "running",
          siteSlugs: targetSlugs,
        });
        await tx.insert(syncBatchMembersTable).values(
          batchPlan.unassignedResidentIds.map((residentId) => ({
            batchId: batchPlan.createdBatchId!,
            residentId,
          })),
        );
      });
    }
    if (batchPlan.touchedBatchIds.length > 0) {
      await db.update(syncBatchesTable)
        .set({ status: "running", finishedAt: null })
        .where(inArray(syncBatchesTable.id, batchPlan.touchedBatchIds));
    }

    const siteIdBySlug = new Map(sites.map((site) => [site.slug, site.id]));
    const siteIdsByResidentId = new Map(
      residentIds.map((residentId) => [
        residentId,
        selection.targetSiteSlugsByResidentId.get(residentId)!.map((slug) => siteIdBySlug.get(slug)!),
      ]),
    );
    const jobId = randomUUID();
    const startedAt = new Date().toISOString();
    activeJob = {
      id: jobId,
      force: false,
      startedAt,
      status: "running",
      stopRequested: false,
      total: eligibleResidents.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      running: true,
      sites: sites.map((site) => ({
        siteId: site.id,
        siteName: site.name,
        siteSlug: site.slug,
        total: [...siteIdsByResidentId.values()].filter((ids) => ids.includes(site.id)).length,
        completed: 0,
        succeeded: 0,
        failed: 0,
        skipped: 0,
        status: "waiting",
        currentResident: null,
        lastError: null,
      })),
      batchId: batchPlan.createdBatchId ?? batchPlan.touchedBatchIds[0],
      batchIds: batchPlan.touchedBatchIds,
      catchUp,
    };
    const report = createSyncSessionReport(eligibleResidents, {
      catchUp,
      retryOf: source.id,
      targetSiteSlugsByResidentId: selection.targetSiteSlugsByResidentId,
    });
    try {
      await db.insert(syncSessionsTable).values({
        id: jobId,
        status: "running",
        siteSlugs: targetSlugs,
        report: report as unknown as Record<string, unknown>,
        startedAt: new Date(startedAt),
        updatedAt: new Date(startedAt),
      });
    } catch (error) {
      try {
        if (batchPlan.touchedBatchIds.length > 0) {
          await db
            .update(syncBatchesTable)
            .set({ status: "failed", finishedAt: new Date() })
            .where(inArray(syncBatchesTable.id, batchPlan.touchedBatchIds));
        }
      } finally {
        activeJob = null;
      }
      throw error;
    }

    res.json(RetryFailedSyncSessionResidentsResponse.parse({
      jobId,
      batchId: activeJob.batchId ?? null,
      total: eligibleResidents.length,
      running: true,
    }));
    runBackgroundOperation(
      "bulk sync retry",
      () => runBulkSyncBackground(jobId, eligibleResidents, report, undefined, siteIdsByResidentId),
    ).catch((err) => {
      handleBulkSyncBackgroundCrash(jobId, err, "Saved report retry background job crashed");
    });
  } finally {
    releaseStartReservation();
  }
});

// ─── GET /sync/status — global + per-site counts ─────────────────────────────

router.get("/sync/status", async (_req, res): Promise<void> => {
  // Historical sync timestamps remain historical; these counts intentionally
  // exclude archived/new-registration and expired or unapproved tenant records.
  const syncEligible = and(
    isNull(residentsTable.archivedAt),
    ne(residentsTable.selfRegistered, true),
    or(
      isNull(residentsTable.residentType),
      ne(residentsTable.residentType, "tenant"),
      and(
        isNotNull(residentsTable.leaseExpiresAt),
        gt(residentsTable.leaseExpiresAt, new Date()),
        sql`exists (
          select 1 from tenant_registrations tr
          where tr.resident_id = ${residentsTable.id}
            and tr.is_latest = true and tr.status = 'approved'
        )`,
      ),
    ),
  );
  const allResidents = await db
    .select({ id: residentsTable.id, syncStatus: residentsTable.syncStatus, syncedAt: residentsTable.syncedAt })
    .from(residentsTable)
    .where(syncEligible);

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
        .where(and(
          eq(residentUnifiAccountsTable.siteId, site.id),
          ...(allResidents.length ? [inArray(residentUnifiAccountsTable.residentId, allResidents.map((resident) => resident.id))] : [sql`false`]),
        ));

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

// ─── Persistent, read-only live console verification ──────────────────────────
// This is intentionally distinct from historical sync status: it does no imports,
// creates, updates, or policy assignment calls against UniFi.
router.get("/sync/verification", async (_req, res): Promise<void> => {
  const sites = await db.select().from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true)).orderBy(unifiSitesTable.name);
  const active = await hasActiveConsoleVerification();
  const latest = await Promise.all(sites.map(async (site) => {
    const [latestRun, lastCompleteRun] = await Promise.all([
      latestRunForSite(site.id),
      latestRunForSite(site.id, true),
    ]);
    return {
      siteId: site.id, siteName: site.name, siteSlug: site.slug, latestRun, lastCompleteRun,
      stale: await isConsoleVerificationStale(site.id, lastCompleteRun),
    };
  }));
  const activeRun = active
    ? await db.select({ id: consoleVerificationRunsTable.id }).from(consoleVerificationRunsTable)
      .where(eq(consoleVerificationRunsTable.status, "running")).limit(1)
    : [];
  res.json(GetConsoleVerificationResponse.parse({ sites: latest, activeScanId: activeRun[0]?.id ?? null }));
});

router.post("/sync/verification/:siteId", async (req, res): Promise<void> => {
  const parsed = StartConsoleVerificationParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [site] = await db.select({ id: unifiSitesTable.id }).from(unifiSitesTable)
    .where(and(eq(unifiSitesTable.id, parsed.data.siteId), eq(unifiSitesTable.isActive, true)));
  if (!site) {
    res.status(404).json({ error: "Active UniFi site not found" });
    return;
  }
  if (activeJob?.running) {
    res.status(409).json({ error: "A bulk sync is running; console verification cannot run concurrently" });
    return;
  }
  const run = await startConsoleVerificationRun(site.id);
  if (!run) {
    res.status(409).json({ error: "A console verification scan is already running" });
    return;
  }
  req.log.info({ siteId: site.id, runId: run.id }, "Read-only console verification started");
  res.status(202).json(run);
});

router.get("/sync/verification/:siteId", async (req, res): Promise<void> => {
  const params = GetConsoleVerificationResultsParams.safeParse(req.params);
  const query = GetConsoleVerificationResultsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  if (!query.success) {
    res.status(400).json({ error: query.error.message });
    return;
  }
  const result = await resultsForRun(params.data.siteId, query.data.runId);
  res.json(GetConsoleVerificationResultsResponse.parse(result));
});

// This identifier preserves the completed plate-correction sync as a stable,
// filterable record. It is derived from the immutable activity-log interval,
// so later retries cannot remove residents from the original failure set.
const PLATE_CORRECTION_SYNC_RUN = {
  id: "SYNC-20260914-1525",
  startedAt: new Date("2026-09-14T15:25:00.000Z"),
  finishedAt: new Date("2026-09-14T19:06:00.000Z"),
};

router.get("/sync/failure-runs/plate-correction", async (_req, res): Promise<void> => {
  const failedAttempts = await db
    .select({
      residentId: activityLogsTable.entityId,
      residentName: activityLogsTable.entityName,
      failedAt: activityLogsTable.createdAt,
      error: activityLogsTable.message,
    })
    .from(activityLogsTable)
    .where(
      and(
        eq(activityLogsTable.entityType, "resident"),
        eq(activityLogsTable.action, "sync_failed"),
        gte(activityLogsTable.createdAt, PLATE_CORRECTION_SYNC_RUN.startedAt),
        lt(activityLogsTable.createdAt, PLATE_CORRECTION_SYNC_RUN.finishedAt),
      ),
    )
    .orderBy(asc(activityLogsTable.createdAt));

  const residentsById = new Map<number, {
    residentId: number;
    residentName: string;
    firstFailedAt: Date;
    lastFailedAt: Date;
    attemptCount: number;
    errors: string[];
  }>();

  for (const attempt of failedAttempts) {
    const existing = residentsById.get(attempt.residentId);
    if (existing) {
      existing.lastFailedAt = attempt.failedAt;
      existing.attemptCount += 1;
      if (attempt.error && !existing.errors.includes(attempt.error)) {
        existing.errors.push(attempt.error);
      }
      continue;
    }
    residentsById.set(attempt.residentId, {
      residentId: attempt.residentId,
      residentName: attempt.residentName,
      firstFailedAt: attempt.failedAt,
      lastFailedAt: attempt.failedAt,
      attemptCount: 1,
      errors: attempt.error ? [attempt.error] : [],
    });
  }

  const failedResidents = [...residentsById.values()]
    .sort((a, b) => a.residentName.localeCompare(b.residentName));

  res.json({
    runId: PLATE_CORRECTION_SYNC_RUN.id,
    startedAt: PLATE_CORRECTION_SYNC_RUN.startedAt,
    finishedAt: PLATE_CORRECTION_SYNC_RUN.finishedAt,
    failedAttemptCount: failedAttempts.length,
    failedResidentCount: failedResidents.length,
    failedResidents,
  });
});

type PlateCorrectionRow = {
  vehicleId: number;
  residentId: number;
  firstName: string;
  lastName: string;
  storedPlate: string;
  residentType: string | null;
  archivedAt: Date | null;
  correctedAt: Date | null;
  originalPlate: string | null;
  isCorrected: boolean;
};

async function getPlateCorrectionStatus(messagePattern: string, targetSiteSlugs?: string[]) {
  const auditRows = await db
    .select({
      vehicleId: activityLogsTable.entityId,
      residentId: vehiclesTable.residentId,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      storedPlate: vehiclesTable.licensePlate,
      residentType: residentsTable.residentType,
      archivedAt: residentsTable.archivedAt,
      correctedAt: activityLogsTable.createdAt,
      message: activityLogsTable.message,
    })
    .from(activityLogsTable)
    .innerJoin(vehiclesTable, eq(activityLogsTable.entityId, vehiclesTable.id))
    .innerJoin(residentsTable, eq(vehiclesTable.residentId, residentsTable.id))
    .where(
      and(
        eq(activityLogsTable.entityType, "vehicle"),
        eq(activityLogsTable.action, "updated"),
        like(activityLogsTable.message, messagePattern),
      ),
    );

  const rowsByVehicleId = new Map<number, PlateCorrectionRow>();
  for (const row of auditRows) {
    const prefix = "Normalized license plate formatting:";
    const message = row.message ?? "";
    const originalPlate = message.startsWith(prefix)
      ? message.slice(prefix.length).split(" → ")[0]?.trim() ?? null
      : null;
    rowsByVehicleId.set(row.vehicleId, {
      vehicleId: row.vehicleId,
      residentId: row.residentId,
      firstName: row.firstName,
      lastName: row.lastName,
      storedPlate: row.storedPlate,
      residentType: row.residentType,
      archivedAt: row.archivedAt,
      correctedAt: row.correctedAt,
      originalPlate,
      isCorrected: true,
    });
  }

  // Before the cleanup is applied, include the still-formatted records in the
  // same batch. This makes the front end show the complete production scope
  // (historically corrected + still pending) instead of only the audit rows.
  if (messagePattern === "Normalized license plate formatting:%") {
    const pendingRows = await db
      .select({
        vehicleId: vehiclesTable.id,
        residentId: vehiclesTable.residentId,
        firstName: residentsTable.firstName,
        lastName: residentsTable.lastName,
        storedPlate: vehiclesTable.licensePlate,
        residentType: residentsTable.residentType,
        archivedAt: residentsTable.archivedAt,
      })
      .from(vehiclesTable)
      .innerJoin(residentsTable, eq(vehiclesTable.residentId, residentsTable.id))
      .where(sql`${vehiclesTable.licensePlate} ~ '[[:space:]-]'`);

    for (const row of pendingRows) {
      rowsByVehicleId.set(row.vehicleId, {
        ...row,
        correctedAt: null,
        originalPlate: row.storedPlate,
        isCorrected: false,
      });
    }
  }

  const correctionRows = [...rowsByVehicleId.values()];
  const correctedVehicleIds = new Set(
    correctionRows.filter((row) => row.isCorrected).map((row) => row.vehicleId),
  );
  const pendingVehicleIds = new Set(
    correctionRows.filter((row) => !row.isCorrected).map((row) => row.vehicleId),
  );
  const eligibleRows = correctionRows.filter(
    (row) => row.archivedAt === null && row.residentType !== "tenant",
  );
  const affectedResidentsById = new Map<number, {
    residentId: number;
    residentName: string;
    correctedAt: Date;
    vehicles: Map<number, {
      vehicleId: number;
      licensePlate: string;
      originalPlate: string | null;
      correctedPlate: string;
      isCorrected: boolean;
    }>;
  }>();
  for (const row of eligibleRows) {
    const resident = affectedResidentsById.get(row.residentId) ?? {
      residentId: row.residentId,
      residentName: `${row.firstName} ${row.lastName}`.trim(),
      correctedAt: row.correctedAt ?? new Date(0),
      vehicles: new Map(),
    };
    if (row.correctedAt && row.correctedAt > resident.correctedAt) {
      resident.correctedAt = row.correctedAt;
    }
    resident.vehicles.set(row.vehicleId, {
      vehicleId: row.vehicleId,
      licensePlate: row.storedPlate,
      originalPlate: row.originalPlate,
      correctedPlate: row.isCorrected ? row.storedPlate : row.storedPlate
        .toUpperCase()
        .replace(/[\s-]/g, ""),
      isCorrected: row.isCorrected,
    });
    affectedResidentsById.set(row.residentId, resident);
  }
  const affectedResidents = [...affectedResidentsById.values()]
    .map((resident) => ({
      residentId: resident.residentId,
      residentName: resident.residentName,
      correctedAt: resident.correctedAt.getTime() === 0 ? null : resident.correctedAt,
      readyToSync: [...resident.vehicles.values()].every((vehicle) => vehicle.isCorrected),
      vehicles: [...resident.vehicles.values()],
    }))
    .sort((a, b) => a.residentName.localeCompare(b.residentName));
  const eligibleResidentIds = affectedResidents.map((resident) => resident.residentId);
  const correctedAtByResidentId = new Map(
    affectedResidents.map((resident) => [resident.residentId, resident.correctedAt]),
  );

  const siteFilter =
    targetSiteSlugs && targetSiteSlugs.length > 0
      ? and(eq(unifiSitesTable.isActive, true), inArray(unifiSitesTable.slug, targetSiteSlugs))
      : eq(unifiSitesTable.isActive, true);
  const sites = await db
    .select({
      siteId: unifiSitesTable.id,
      siteName: unifiSitesTable.name,
      siteSlug: unifiSitesTable.slug,
    })
    .from(unifiSitesTable)
    .where(siteFilter);

  const residentIdsNeedingSync = new Set(
    affectedResidents
      .filter((resident) => !resident.readyToSync)
      .map((resident) => resident.residentId),
  );
  if (sites.length === 0) {
    eligibleResidentIds.forEach((residentId) => residentIdsNeedingSync.add(residentId));
  }
  const siteStatusResults = await Promise.all(
    sites.map(async (site) => {
      const accounts =
        eligibleResidentIds.length > 0
          ? await db
              .select({
                residentId: residentUnifiAccountsTable.residentId,
                syncStatus: residentUnifiAccountsTable.syncStatus,
                syncError: residentUnifiAccountsTable.syncError,
                syncedAt: residentUnifiAccountsTable.syncedAt,
              })
              .from(residentUnifiAccountsTable)
              .where(
                and(
                  eq(residentUnifiAccountsTable.siteId, site.siteId),
                  inArray(residentUnifiAccountsTable.residentId, eligibleResidentIds),
                ),
              )
          : [];

      const accountByResidentId = new Map(accounts.map((account) => [account.residentId, account]));
      const accountedIds = new Set(accountByResidentId.keys());
      const counts = { synced: 0, pending: 0, error: 0, notSynced: eligibleResidentIds.length - accountedIds.size };
      let lastError: string | null = null;
      let lastSyncAt: Date | null = null;
      const residentStatuses: Array<{
        residentId: number;
        status: "synced" | "pending" | "error" | "not_synced";
        syncError: string | null;
        syncedAt: Date | null;
      }> = [];

      for (const residentId of eligibleResidentIds) {
        const account = accountByResidentId.get(residentId);
        const correctedAt = correctedAtByResidentId.get(residentId);
        const syncedAfterCorrection =
          account?.syncStatus === "synced" &&
          account.syncedAt !== null &&
          correctedAt !== null &&
          correctedAt !== undefined &&
          account.syncedAt >= correctedAt;
        if (!syncedAfterCorrection) {
          residentIdsNeedingSync.add(residentId);
        }
        residentStatuses.push({
          residentId,
          status: syncedAfterCorrection
            ? "synced"
            : account?.syncStatus === "error"
              ? "error"
              : account?.syncStatus === "pending" || account?.syncStatus === "synced"
                ? "pending"
                : "not_synced",
          syncError: account?.syncError ?? null,
          syncedAt: account?.syncedAt ?? null,
        });
      }

      for (const account of accounts) {
        const correctedAt = correctedAtByResidentId.get(account.residentId);
        const syncedAfterCorrection =
          account.syncStatus === "synced" &&
          account.syncedAt !== null &&
          correctedAt !== null &&
          correctedAt !== undefined &&
          account.syncedAt >= correctedAt;
        if (syncedAfterCorrection) counts.synced++;
        else if (account.syncStatus === "pending") counts.pending++;
        else if (account.syncStatus === "error") {
          counts.error++;
          if (!lastError && account.syncError) lastError = account.syncError;
        } else if (account.syncStatus === "synced") {
          // A historical "synced" row does not verify a plate corrected later.
          counts.pending++;
        } else counts.notSynced++;
        if (account.syncedAt && (!lastSyncAt || account.syncedAt > lastSyncAt)) {
          lastSyncAt = account.syncedAt;
        }
      }

      return { ...site, ...counts, lastError, lastSyncAt, residentStatuses };
    }),
  );
  const siteStatuses = siteStatusResults.map(({ residentStatuses: _residentStatuses, ...site }) => site);
  const residentSiteStatusesById = new Map<number, Array<{
    siteId: number;
    siteName: string;
    siteSlug: string;
    status: "synced" | "pending" | "error" | "not_synced";
    syncError: string | null;
    syncedAt: Date | null;
  }>>();
  for (const site of siteStatusResults) {
    for (const residentStatus of site.residentStatuses) {
      const statuses = residentSiteStatusesById.get(residentStatus.residentId) ?? [];
      statuses.push({
        siteId: site.siteId,
        siteName: site.siteName,
        siteSlug: site.siteSlug,
        status: residentStatus.status,
        syncError: residentStatus.syncError,
        syncedAt: residentStatus.syncedAt,
      });
      residentSiteStatusesById.set(residentStatus.residentId, statuses);
    }
  }

  const pendingResidentIds = eligibleResidentIds.filter((residentId) =>
    residentIdsNeedingSync.has(residentId),
  );
  return {
    correctedVehicleCount: correctedVehicleIds.size,
    pendingVehicleCount: pendingVehicleIds.size,
    totalVehicleCount: correctedVehicleIds.size + pendingVehicleIds.size,
    affectedResidentCount: eligibleResidentIds.length,
    pendingResidentCount: pendingResidentIds.length,
    residentIds: pendingResidentIds,
    affectedResidents: affectedResidents
      .filter((resident) => residentIdsNeedingSync.has(resident.residentId))
      .map((resident) => ({
        ...resident,
        siteStatuses: residentSiteStatusesById.get(resident.residentId) ?? [],
      })),
    sites: siteStatuses,
  };
}

// The original cleanup previews are intentionally empty after stored values are
// corrected. Keep affected resident sets recoverable from the audit trail so
// staff can retry any UniFi site that was unavailable during the first sync.

router.get("/sync/texas-plate-correction", async (_req, res): Promise<void> => {
  res.json(await getPlateCorrectionStatus(
    "Corrected Texas state prefix:%",
    ["east-gate-nvr", "west-gate-nvr"],
  ));
});

router.get("/sync/plate-spacing-correction", async (_req, res): Promise<void> => {
  res.json(await getPlateCorrectionStatus("Normalized license plate formatting:%"));
});

router.get("/sync/east-gate-catch-up", async (_req, res): Promise<void> => {
  const { eastSiteId: _eastSiteId, ...status } = await getEastGateCatchUpStatus();
  res.json(status);
});

// ─── GET /sync/residents/progress — poll live job state ──────────────────────

router.get("/sync/residents/progress", (_req, res): void => {
  res.json(
    activeJob ?? {
      running: false,
      status: "stopped",
      stopRequested: false,
      total: 0,
      completed: 0,
      succeeded: 0,
      failed: 0,
      sites: [],
    },
  );
});

// ─── DELETE /sync/residents — cancel the running bulk sync job ───────────────

router.delete("/sync/residents", async (req, res): Promise<void> => {
  if (!activeJob || !activeJob.running) {
    res.status(404).json({ error: "No sync job is currently running" });
    return;
  }
  const requestedJobId = req.query["jobId"];
  if (requestedJobId !== undefined && (typeof requestedJobId !== "string" || requestedJobId !== activeJob.id)) {
    res.status(409).json({ error: "The requested sync job is no longer the active job", job: activeJob });
    return;
  }
  // Do not clear running until the in-flight resident has returned. This keeps
  // the overlap guard effective and lets the observer account for every
  // console call already in progress.
  activeJob.stopRequested = true;
  const batchIds = activeJob.batchIds ?? (activeJob.batchId ? [activeJob.batchId] : []);
  if (batchIds.length > 0) {
    await db
      .update(syncBatchesTable)
      .set({ status: "cancelled", finishedAt: new Date() })
      .where(inArray(syncBatchesTable.id, batchIds));
  }
  req.log.info(
    { jobId: activeJob.id, completed: activeJob.completed, total: activeJob.total },
    "Bulk sync cancelled by user",
  );
  res.json({ ...activeJob, cancelled: true });
});

// ─── POST /sync/residents — start background bulk sync (returns immediately) ──

router.post("/sync/residents", async (req, res): Promise<void> => {
  const force = req.query["force"] === "true" || req.query["force"] === "1";
  const catchUp = req.query["catchUp"] === "true";
  if (
    req.query["catchUp"] !== undefined &&
    req.query["catchUp"] !== "true" &&
    req.query["catchUp"] !== "false"
  ) {
    res.status(400).json({ error: "catchUp must be true or false" });
    return;
  }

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

  // Staff approving self-registrations from the Pending Registrations queue.
  // Only valid for an explicit selection; never widens "sync all".
  const approvePendingRegistrations = req.body?.approvePendingRegistrations === true;
  if (approvePendingRegistrations && (residentIdFilter === null || residentIdFilter.length === 0 || catchUp || force)) {
    res.status(400).json({ error: "Pending registration approval requires an explicit resident selection" });
    return;
  }

  if (catchUp) {
    const validation = validateEastGateCatchUpSelection(
      req.body?.residentIds,
      req.query["force"] !== undefined,
      slugFilter,
    );
    if ("error" in validation) {
      res.status(400).json({ error: validation.error });
      return;
    }
  }

  const releaseStartReservation = await reserveBulkSyncStart(res);
  if (!releaseStartReservation) return;

  try {
  const allActiveSites = await db
    .select({ id: unifiSitesTable.id, name: unifiSitesTable.name, slug: unifiSitesTable.slug })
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

  if (catchUp) {
    const catchUpStatus = await getEastGateCatchUpStatus(residentIdFilter!);
    if (!catchUpStatus.sitesAvailable) {
      res.status(409).json({ error: "East Gate and West Gate must both be active" });
      return;
    }
    const rowsById = new Map(catchUpStatus.rows.map((row) => [row.id, row]));
    const invalidIds = residentIdFilter!.filter((id) => !rowsById.get(id)?.eligible);
    if (invalidIds.length > 0) {
      res.status(409).json({
        error: "Selection is stale or contains residents who are no longer eligible for East Gate catch-up",
        residentIds: invalidIds,
      });
      return;
    }
  }

  // Build the pool of residents to operate on.
  //
  // Every bulk path excludes residents who are not ready for UniFi: self-registered
  // residents awaiting staff review and tenants without an approved lease date.
  // They remain available in separate Residents-page views.
  const syncEligible = and(
    isNull(residentsTable.archivedAt),
    sql`not ${pendingRegistrationCondition()}`,
    or(
      isNull(residentsTable.residentType),
      ne(residentsTable.residentType, "tenant"),
      isNotNull(residentsTable.leaseExpiresAt),
    ),
  );
  let allResidentIds: number[];
  if (approvePendingRegistrations) {
    // Each selected resident must still be in the pending queue. Tenants also
    // need an approved, unexpired lease — selecting them does not approve a lease.
    const pendingEligible = and(
      pendingRegistrationCondition(),
      or(
        isNull(residentsTable.residentType),
        ne(residentsTable.residentType, "tenant"),
        and(
          isNotNull(residentsTable.leaseExpiresAt),
          gt(residentsTable.leaseExpiresAt, new Date()),
          sql`exists (
            select 1 from tenant_registrations tr
            where tr.resident_id = ${residentsTable.id}
              and tr.is_latest = true and tr.status = 'approved'
          )`,
        ),
      ),
    );
    allResidentIds = (
      await db
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(and(pendingEligible, inArray(residentsTable.id, residentIdFilter!)))
    ).map((r) => r.id);
    const eligibleSet = new Set(allResidentIds);
    const blockedIds = [...new Set(residentIdFilter!)].filter((id) => !eligibleSet.has(id));
    if (blockedIds.length > 0) {
      res.status(400).json({
        error: "Some selected registrations cannot be synced yet: tenants need an approved lease, and the rest are no longer pending. Refresh and try again.",
        residentIds: blockedIds,
      });
      return;
    }
    req.log.info({ residentCount: allResidentIds.length }, "Sync selected: staff-approved pending registrations");
  } else if (residentIdFilter !== null && residentIdFilter.length > 0) {
    // Selecting a resident and pressing Sync is staff approval (staff request,
    // 2026-12-12), so self-registered residents are allowed here. Tenants
    // still need an approved lease; archived profiles never sync.
    const selectionEligible = and(
      isNull(residentsTable.archivedAt),
      or(
        isNull(residentsTable.residentType),
        ne(residentsTable.residentType, "tenant"),
        isNotNull(residentsTable.leaseExpiresAt),
      ),
    );
    allResidentIds = (
      await db
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(and(selectionEligible, inArray(residentsTable.id, residentIdFilter)))
    ).map((r) => r.id);
    if (allResidentIds.length !== new Set(residentIdFilter).size) {
      res.status(400).json({
        error: "Selection includes an archived resident or a tenant without an approved lease. Approve the tenant's lease or remove them from the selection.",
      });
      return;
    }
  } else {
    // Bulk mode uses the same eligibility rule as the Residents page.
    allResidentIds = (
      await db
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(syncEligible)
    ).map((r) => r.id);
  }

  let needsSyncIds: number[];

  if (force || residentIdFilter !== null) {
    // Force mode (or selected-residents mode): queue all target residents for sync.
    //
    // We do NOT pre-reset residentsTable.syncStatus or residentUnifiAccountsTable
    // here. Wiping per-site rows would destroy existing site flags (e.g. "synced
    // to West Gate") before the engine has a chance to re-confirm them, making it
    // impossible to tell which residents are genuinely out of sync vs which are
    // just being re-pushed. The sync engine looks up each resident's stored
    // unifiUserId per site and updates the existing UniFi user directly — no wipe
    // needed. Status transitions happen one resident at a time as the engine runs.
    req.log.info(
      { residentCount: allResidentIds.length, force, selectedIds: residentIdFilter },
      residentIdFilter !== null ? "Sync selected: queuing chosen residents" : "Force re-sync: queuing all residents",
    );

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

    // (d) Residents with data changes made while already synced (e.g. policy
    //     added/removed) — these are flagged without touching syncStatus so the
    //     per-site and global sync badges remain intact until the sync runs.
    const pendingChangesIds = (
      await db
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(eq(residentsTable.hasPendingChanges, true))
    ).map((r) => r.id);

    // Intersect with allResidentIds (non-archived) to ensure archived residents
    // are never queued even if their syncStatus is pending/error/not_synced
    const activeIdSet = new Set(allResidentIds);
    needsSyncIds = [...new Set([...globalPendingIds, ...perSiteFailedIds, ...missingRowIds, ...pendingChangesIds])].filter(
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
  if (await hasActiveConsoleVerification()) {
    res.status(409).json({ error: "A read-only console verification scan is running; wait for it before bulk sync" });
    return;
  }

  if (pendingResidents.length === 0) {
    res.json({ jobId: null, total: 0, running: false, alreadySynced: true });
    return;
  }

  // Explicit selections receive immutable, persistent batch membership. A resident
  // already assigned to an earlier batch stays there and is never silently moved.
  let batchId: string | undefined;
  let batchIds: string[] | undefined;
  if (residentIdFilter !== null) {
    const existingMembers = await db
      .select({ residentId: syncBatchMembersTable.residentId, batchId: syncBatchMembersTable.batchId })
      .from(syncBatchMembersTable)
      .where(inArray(syncBatchMembersTable.residentId, needsSyncIds));
    // Pending-registration approvals have no batch filter on their page, so a
    // mixed selection keeps earlier members in their original batch and puts
    // only the new residents in a fresh one — membership is never moved.
    if (catchUp || approvePendingRegistrations) {
      const plan = planEastGateCatchUpBatches(needsSyncIds, existingMembers, createSyncBatchId);
      if (plan.createdBatchId) {
        await db.transaction(async (tx) => {
          await tx.insert(syncBatchesTable).values({
            id: plan.createdBatchId!,
            status: "running",
            siteSlugs: slugFilter ?? [],
          });
          await tx.insert(syncBatchMembersTable).values(
            plan.unassignedResidentIds.map((residentId) => ({
              batchId: plan.createdBatchId!,
              residentId,
            })),
          );
        });
      }
      batchIds = plan.touchedBatchIds;
      batchId = plan.createdBatchId ?? plan.touchedBatchIds[0];
      if (batchIds.length > 0) {
        await db
          .update(syncBatchesTable)
          .set({ status: "running", finishedAt: null })
          .where(inArray(syncBatchesTable.id, batchIds));
      }
    } else if (existingMembers.length > 0) {
      const existingBatchIds = [...new Set(existingMembers.map((member) => member.batchId))];
      if (existingMembers.length !== needsSyncIds.length || existingBatchIds.length !== 1) {
        res.status(409).json({
          error: `This selection mixes residents from an existing batch with other residents. Filter by “Not assigned” to create a new batch, or filter by one batch to retry it.`,
        });
        return;
      }
      batchId = existingBatchIds[0]!;
      await db
        .update(syncBatchesTable)
        .set({ status: "running", finishedAt: null })
        .where(eq(syncBatchesTable.id, batchId));
    } else {
      batchId = createSyncBatchId();
      await db.transaction(async (tx) => {
        await tx.insert(syncBatchesTable).values({
          id: batchId!,
          status: "running",
          siteSlugs: slugFilter ?? [],
        });
        await tx.insert(syncBatchMembersTable).values(
          needsSyncIds.map((residentId) => ({ batchId: batchId!, residentId })),
        );
      });
    }
  }

  // Create job and return immediately — sync runs in background to avoid proxy timeout
  const jobId = randomUUID();
  activeJob = {
    id: jobId,
    force,
    startedAt: new Date().toISOString(),
    status: "running",
    stopRequested: false,
    total: pendingResidents.length,
    completed: 0,
    succeeded: 0,
    failed: 0,
    running: true,
    sites: filteredSites.map((site) => ({
      siteId: site.id,
      siteName: site.name,
      siteSlug: site.slug,
      total: pendingResidents.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      status: "waiting",
      currentResident: null,
      lastError: null,
    })),
    batchId,
    batchIds,
    catchUp,
  };
  const intendedSiteSlugs = filteredSites.map((site) => site.slug);
  const sessionReport = createSyncSessionReport(pendingResidents, {
    catchUp,
    targetSiteSlugsByResidentId: new Map(
      pendingResidents.map((resident) => [resident.id, intendedSiteSlugs]),
    ),
  });

  // Accountability is established before the caller is told the job started.
  // A persistence failure propagates as an explicit 500 and no console call starts.
  try {
    await db.insert(syncSessionsTable).values({
      id: jobId,
      status: "running",
      siteSlugs: filteredSites.map((site) => site.slug),
      report: sessionReport as unknown as Record<string, unknown>,
      startedAt: new Date(activeJob.startedAt),
      updatedAt: new Date(activeJob.startedAt),
    });
  } catch (error) {
    const failedBatchIds = activeJob.batchIds ?? (activeJob.batchId ? [activeJob.batchId] : []);
    try {
      if (failedBatchIds.length > 0) {
        await db
          .update(syncBatchesTable)
          .set({ status: "failed", finishedAt: new Date() })
          .where(inArray(syncBatchesTable.id, failedBatchIds));
      }
    } finally {
      activeJob = null;
    }
    throw error;
  }

  req.log.info({ jobId, batchId, total: pendingResidents.length, force, slugFilter }, "Bulk sync job started");
  res.json({ jobId, batchId: batchId ?? null, total: pendingResidents.length, running: true });

  // Thread the site filter so each resident only syncs to the chosen sites
  const siteIdsFilter = slugFilter !== null && slugFilter.length > 0 ? activeSiteIds : undefined;

  // Fire-and-forget — never awaited so the HTTP response is already sent
  runBackgroundOperation(
    "bulk resident sync",
    () => runBulkSyncBackground(jobId, pendingResidents, sessionReport, siteIdsFilter),
  ).catch((err) => {
    handleBulkSyncBackgroundCrash(jobId, err, "Bulk sync background job crashed");
  });
  } finally {
    releaseStartReservation();
  }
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

// ─── Intercom Directory Sync ──────────────────────────────────────────────────
// Creates/updates one ua_viewer profile per unit in the UniFi intercom
// directory so visitors see "Unit 101" instead of 4,000 individual names.

interface IntercomSyncJob {
  running: boolean;
  created: number;
  updated: number;
  failed: number;
  total: number;
  errors: string[];
  finishedAt: string | null;
}

let intercomJob: IntercomSyncJob | null = null;

function intercomSlugify(s: string): string {
  return s.toLowerCase().trim().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");
}

const UNIFI_NAME_MAX = 64;

function makeIntercomDisplayName(unitNumber: string, unitPrefix: string): string {
  const trimmed = unitNumber.trim();
  const prefixLower = unitPrefix.toLowerCase();
  let name: string;
  if (
    trimmed.toLowerCase().startsWith(prefixLower + " ") ||
    trimmed.toLowerCase() === prefixLower
  ) {
    name = trimmed;
  } else {
    name = `${unitPrefix} ${trimmed}`.trim();
  }
  // UniFi rejects first_name values longer than 64 characters (CODE_PARAMS_INVALID).
  if (name.length > UNIFI_NAME_MAX) {
    name = name.slice(0, UNIFI_NAME_MAX).trim();
  }
  return name;
}

interface IntercomUnit {
  displayName: string;
  employeeNumber: string;
  primaryEmail: string | null;
  allEmails: string[];
  residentCount: number;
}

async function buildIntercomUnitGroups(
  unitPrefix: string,
): Promise<{ units: IntercomUnit[]; skipped: number; totalResidents: number }> {
  const [withUnit, allActive] = await Promise.all([
    db
      .select({
        firstName: residentsTable.firstName,
        lastName: residentsTable.lastName,
        unitNumber: residentsTable.unitNumber,
        email: residentsTable.email,
        secEmail: residentsTable.secEmail,
      })
      .from(residentsTable)
      .where(and(isNull(residentsTable.archivedAt), isNotNull(residentsTable.unitNumber))),
    db
      .select({ id: residentsTable.id })
      .from(residentsTable)
      .where(isNull(residentsTable.archivedAt)),
  ]);

  const skipped = allActive.length - withUnit.length;
  const unitMap = new Map<string, IntercomUnit>();

  for (const r of withUnit) {
    const raw = r.unitNumber!.trim();
    if (!raw || !intercomSlugify(raw)) continue;
    const key = raw.toLowerCase();
    if (!unitMap.has(key)) {
      unitMap.set(key, {
        displayName: makeIntercomDisplayName(raw, unitPrefix),
        employeeNumber: `unit:${intercomSlugify(raw)}`,
        primaryEmail: null,
        allEmails: [],
        residentCount: 0,
      });
    }
    const g = unitMap.get(key)!;
    g.residentCount++;
    if (r.email) {
      g.allEmails.push(r.email);
      if (!g.primaryEmail) g.primaryEmail = r.email;
    }
    if (r.secEmail) g.allEmails.push(r.secEmail);
  }

  const units = [...unitMap.values()].sort((a, b) =>
    a.displayName.localeCompare(b.displayName),
  );
  return { units, skipped, totalResidents: withUnit.length };
}

async function runIntercomSyncBackground(
  siteSlug: string,
  token: string,
  bridgeHost: string | undefined,
  userType: string,
  units: IntercomUnit[],
  log: typeof logger,
): Promise<void> {
  const ACCESS_API = "/api/v1/developer";
  const DELAY_MS = 200;
  const BATCH_SIZE = 10;
  const BATCH_PAUSE_MS = 2000;

  // Fetch all existing users and build a map of employee_number → id so we
  // know which unit profiles already exist (update) vs need creating.
  const allUsers: { id: string; employee_number?: string }[] = [];
  let page = 1;
  while (true) {
    try {
      const result = await siteRequest<{ data: { id: string; employee_number?: string }[] }>(
        siteSlug, token, "GET",
        `${ACCESS_API}/users?page_size=100&page_num=${page}`,
        undefined, bridgeHost,
      );
      const users = result.data ?? [];
      allUsers.push(...users);
      if (users.length < 100) break;
      page++;
    } catch (err) {
      log.error({ err }, "intercom: failed to fetch existing users");
      break;
    }
    await new Promise((r) => setTimeout(r, DELAY_MS));
  }

  const existingMap = new Map<string, string>(); // employeeNumber → UniFi user id
  for (const u of allUsers) {
    if (u.employee_number?.startsWith("unit:")) {
      existingMap.set(u.employee_number, u.id);
    }
  }

  for (let i = 0; i < units.length; i++) {
    if (!intercomJob?.running) break;
    const unit = units[i]!;
    const existingId = existingMap.get(unit.employeeNumber);
    const uniqueEmails = [...new Set(unit.allEmails.filter(Boolean))];
    const payload = {
      first_name: unit.displayName,
      last_name: "",
      employee_number: unit.employeeNumber,
      user_type: userType,
      ...(unit.primaryEmail ? { user_email: unit.primaryEmail } : {}),
    };

    try {
      if (existingId) {
        await siteRequest(siteSlug, token, "PUT", `${ACCESS_API}/users/${existingId}`, payload, bridgeHost);
        await new Promise((r) => setTimeout(r, DELAY_MS));
        if (intercomJob) intercomJob.updated++;
      } else {
        let result = await siteRequest<{ data?: { id: string }; code?: string; msg?: string }>(
          siteSlug, token, "POST", `${ACCESS_API}/users`, payload, bridgeHost,
        );
        await new Promise((r) => setTimeout(r, DELAY_MS));

        // If the email is already used by another UniFi profile (e.g. the resident's
        // regular access account created by resident sync), retry with a synthetic unique
        // email derived from the unit slug. UniFi requires an email to create a new user,
        // so we cannot simply omit it — we use a placeholder that won't conflict.
        if (result.code === "CODE_ADMIN_EMAIL_EXIST") {
          const syntheticEmail = `${unit.employeeNumber.replace(":", "-")}@intercom-unit.noreply`;
          result = await siteRequest<{ data?: { id: string }; code?: string; msg?: string }>(
            siteSlug, token, "POST", `${ACCESS_API}/users`,
            { ...payload, user_email: syntheticEmail }, bridgeHost,
          );
          await new Promise((r) => setTimeout(r, DELAY_MS));
        }

        if (result.code && result.code !== "SUCCESS") {
          throw new Error(`UniFi rejected create [${result.code}]: ${result.msg ?? result.code}`);
        }
        const newId = result.data?.id;
        if (!newId) throw new Error(`UniFi returned no user ID (${JSON.stringify(result)})`);
        if (intercomJob) intercomJob.created++;


      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (intercomJob) {
        intercomJob.failed++;
        intercomJob.errors.push(`${unit.displayName}: ${msg.slice(0, 200)}`);
      }
      log.warn({ unit: unit.displayName, err: msg }, "intercom: unit sync failed");
    }

    const isLast = i === units.length - 1;
    if (!isLast && (i + 1) % BATCH_SIZE === 0) {
      await new Promise((r) => setTimeout(r, BATCH_PAUSE_MS));
    }
  }

  if (intercomJob) {
    intercomJob.running = false;
    intercomJob.finishedAt = new Date().toISOString();
    log.info(
      { created: intercomJob.created, updated: intercomJob.updated, failed: intercomJob.failed },
      "Intercom sync complete",
    );
  }
}

// ─── GET /sync/intercom/progress ──────────────────────────────────────────────

router.get("/sync/intercom/progress", (_req, res): void => {
  if (!intercomJob) {
    res.json({
      running: false,
      created: 0,
      updated: 0,
      failed: 0,
      total: 0,
      errors: [],
      finishedAt: null,
    });
    return;
  }
  res.json(intercomJob);
});

// ─── DELETE /sync/intercom — stop a running intercom sync ────────────────────

router.delete("/sync/intercom", (_req, res): void => {
  if (!intercomJob || !intercomJob.running) {
    res.status(404).json({ error: "No intercom sync is currently running" });
    return;
  }
  intercomJob.running = false;
  res.json({ ...intercomJob, cancelled: true });
});

// ─── POST /sync/intercom ──────────────────────────────────────────────────────

router.post("/sync/intercom", async (req, res): Promise<void> => {
  // Phase 1 is read-only. The legacy per-unit sync is not Resident-ID linked;
  // it must not be callable (including directly via HTTP) before Phase 2.
  if (req.body?.dryRun !== true) {
    res.status(409).json({ error: "Intercom writes are disabled during Phase 1 until duplicate cleanup and Resident ID linking are verified on both sites" });
    return;
  }
  const {
    siteSlug,
    unitPrefix = "Unit",
    userType = "ua_viewer",
    dryRun = false,
  } = req.body as {
    siteSlug?: string;
    unitPrefix?: string;
    userType?: string;
    dryRun?: boolean;
  };

  const { units, skipped, totalResidents } = await buildIntercomUnitGroups(unitPrefix);

  if (dryRun) {
    res.json({
      dryRun: true,
      units: units.map((u) => ({
        displayName: u.displayName,
        employeeNumber: u.employeeNumber,
        residentCount: u.residentCount,
        primaryEmail: u.primaryEmail,
      })),
      totalUnits: units.length,
      totalResidents,
      skipped,
    });
    return;
  }

  if (intercomJob?.running) {
    res.status(409).json({ error: "A sync is already running — wait for it to finish" });
    return;
  }

  // Load site config from DB — use the specified slug or fall back to the first active site.
  let site;
  if (siteSlug) {
    site = await db
      .select()
      .from(unifiSitesTable)
      .where(and(eq(unifiSitesTable.slug, siteSlug), eq(unifiSitesTable.isActive, true)))
      .then((rows) => rows[0]);
    if (!site) {
      res.status(400).json({ error: `Site "${siteSlug}" not found or not active` });
      return;
    }
  } else {
    site = await db
      .select()
      .from(unifiSitesTable)
      .where(eq(unifiSitesTable.isActive, true))
      .orderBy(unifiSitesTable.id)
      .then((rows) => rows[0]);
    if (!site) {
      res.status(400).json({ error: "No active sites configured — add a site in Settings first" });
      return;
    }
  }

  const token = process.env[site.tokenEnvKey] ?? "";
  if (!token) {
    res.status(400).json({ error: `API token for site "${site.name}" is not set (env var: ${site.tokenEnvKey})` });
    return;
  }

  if (!site.bridgeHost) {
    res.status(400).json({ error: `Site "${site.name}" has no bridge URL configured — add one in Sync Center → site settings` });
    return;
  }

  intercomJob = {
    running: true,
    created: 0,
    updated: 0,
    failed: 0,
    total: units.length,
    errors: [],
    finishedAt: null,
  };

  void runBackgroundOperation(
    "intercom sync",
    () => runIntercomSyncBackground(site.slug, token, site.bridgeHost!, userType, units, req.log),
  );

  res.json({ dryRun: false, started: true, totalUnits: units.length, totalResidents, skipped });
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
