import { Router, type IRouter } from "express";
import { eq, desc, and, gte, lte, sql } from "drizzle-orm";
import {
  db,
  unifiSitesTable,
  accessEventsTable,
  pullCursorsTable,
} from "@workspace/db";
import { ListAccessEventsQueryParams } from "@workspace/api-zod";
import { runPullCycle } from "../lib/event-puller";
import { runBackgroundOperation } from "../lib/dev-maintenance";

const router: IRouter = Router();

// ─── GET /events/pull-status — per-site pull cursor and event counts ──────────

router.get("/events/pull-status", async (_req, res): Promise<void> => {
  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true))
    .orderBy(unifiSitesTable.name);

  const statuses = await Promise.all(
    sites.map(async (site) => {
      const [cursor] = await db
        .select()
        .from(pullCursorsTable)
        .where(eq(pullCursorsTable.siteId, site.id));

      const [{ count }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(accessEventsTable)
        .where(eq(accessEventsTable.siteId, site.id));

      return {
        siteId: site.id,
        siteName: site.name,
        siteSlug: site.slug,
        tokenConfigured: !!process.env[site.tokenEnvKey],
        lastPullAt: cursor?.lastPullAt ?? null,
        lastEventTimestamp: cursor?.lastEventTimestamp ?? null,
        totalEventsPulled: cursor?.totalEventsPulled ?? 0,
        storedEventCount: count,
        lastError: cursor?.lastError ?? null,
      };
    }),
  );

  res.json(statuses);
});

// ─── POST /events/pull — trigger a manual pull cycle ─────────────────────────

router.post("/events/pull", async (req, res): Promise<void> => {
  req.log.info("Manual access event pull triggered");
  void runBackgroundOperation("manual event pull cycle", runPullCycle);
  res.json({ ok: true, message: "Pull cycle started" });
});

// ─── GET /events — list access events with optional filters ──────────────────

router.get("/events", async (req, res): Promise<void> => {
  const parsed = ListAccessEventsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { siteSlug, outcome, credentialType, residentId, dateFrom, dateTo, limit, offset } = parsed.data;

  const conditions = [];

  if (siteSlug) {
    const [site] = await db
      .select({ id: unifiSitesTable.id })
      .from(unifiSitesTable)
      .where(eq(unifiSitesTable.slug, siteSlug));

    if (!site) {
      // Requested site slug not found — return empty result set, not all events
      res.json({ events: [], total: 0, limit, offset });
      return;
    }

    conditions.push(eq(accessEventsTable.siteId, site.id));
  }

  if (outcome) {
    conditions.push(eq(accessEventsTable.outcome, outcome));
  }

  if (credentialType) {
    conditions.push(eq(accessEventsTable.credentialType, credentialType));
  }

  if (residentId !== undefined) {
    conditions.push(eq(accessEventsTable.residentId, residentId));
  }

  if (dateFrom) {
    conditions.push(gte(accessEventsTable.eventTimestamp, dateFrom));
  }

  if (dateTo) {
    conditions.push(lte(accessEventsTable.eventTimestamp, dateTo));
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [events, [{ total }]] = await Promise.all([
    db
      .select({
        id: accessEventsTable.id,
        siteId: accessEventsTable.siteId,
        unifiEventId: accessEventsTable.unifiEventId,
        eventTimestamp: accessEventsTable.eventTimestamp,
        doorName: accessEventsTable.doorName,
        doorId: accessEventsTable.doorId,
        residentId: accessEventsTable.residentId,
        unifiUserId: accessEventsTable.unifiUserId,
        actorName: accessEventsTable.actorName,
        credentialType: accessEventsTable.credentialType,
        outcome: accessEventsTable.outcome,
        createdAt: accessEventsTable.createdAt,
      })
      .from(accessEventsTable)
      .where(where)
      .orderBy(desc(accessEventsTable.eventTimestamp))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(accessEventsTable)
      .where(where),
  ]);

  res.json({ events, total, limit, offset });
});

export default router;
