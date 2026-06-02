import { Router, type IRouter } from "express";
import { eq, and, gte, lte, desc, sql } from "drizzle-orm";
import { db, accessEventsTable, residentsTable, unifiSitesTable } from "@workspace/db";
import {
  GetGateActivityReportQueryParams,
  GetPeakUsageReportQueryParams,
  GetCredentialBreakdownReportQueryParams,
  GetResidentHistoryReportQueryParams,
  GetAnomalyReportQueryParams,
} from "@workspace/api-zod";
import type { SQL } from "drizzle-orm";

const router: IRouter = Router();

type Condition = SQL;

type FilterResult =
  | { ok: true; conditions: NonNullable<Condition>[]; dateFrom: Date; dateTo: Date }
  | { ok: false; status: number; error: string };

// Helper: resolve site slug to site id and return base conditions for every report query.
// Returns { ok: false, status, error } for invalid inputs so callers can return 4xx.
async function resolveFilters(
  siteSlug: string | undefined,
  from: string,
  to: string,
): Promise<FilterResult> {
  const dateFrom = new Date(`${from}T00:00:00.000Z`);
  const dateTo = new Date(`${to}T23:59:59.999Z`);
  if (isNaN(dateFrom.getTime()) || isNaN(dateTo.getTime())) {
    return { ok: false, status: 400, error: "Invalid date format — expected YYYY-MM-DD" };
  }
  if (dateFrom > dateTo) {
    return { ok: false, status: 400, error: "dateFrom must be before or equal to dateTo" };
  }

  const conditions: NonNullable<Condition>[] = [
    gte(accessEventsTable.eventTimestamp, dateFrom),
    lte(accessEventsTable.eventTimestamp, dateTo),
  ];

  if (siteSlug) {
    const [site] = await db
      .select({ id: unifiSitesTable.id })
      .from(unifiSitesTable)
      .where(eq(unifiSitesTable.slug, siteSlug));
    if (!site) {
      return { ok: false, status: 400, error: `Unknown siteSlug: ${siteSlug}` };
    }
    conditions.push(eq(accessEventsTable.siteId, site.id));
  }

  return { ok: true, conditions, dateFrom, dateTo };
}

// ─── GET /reports/gate-activity ───────────────────────────────────────────────

router.get("/reports/gate-activity", async (req, res): Promise<void> => {
  const parsed = GetGateActivityReportQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { dateFrom, dateTo, siteSlug, granularity } = parsed.data;
  const filters = await resolveFilters(siteSlug, dateFrom, dateTo);
  if (!filters.ok) {
    res.status(filters.status).json({ error: filters.error });
    return;
  }

  // granularity is a Zod-validated enum ("day"|"week"|"month"). PostgreSQL's
  // date_trunc() requires a string literal as its first argument — it cannot be
  // passed as a query parameter. Use a static lookup map so no user-supplied
  // string ever reaches sql.raw(); only one of three pre-defined literals can
  // appear in the generated SQL.
  const GRAN_SQL = {
    day:   sql.raw("'day'"),
    week:  sql.raw("'week'"),
    month: sql.raw("'month'"),
  } as const;
  type Gran = keyof typeof GRAN_SQL;
  const gran: Gran = granularity === "month" ? "month" : granularity === "week" ? "week" : "day";
  const granSql = GRAN_SQL[gran];

  const rows = await db
    .select({
      date: sql<string>`TO_CHAR(date_trunc(${granSql}, ${accessEventsTable.eventTimestamp}), 'YYYY-MM-DD')`,
      doorName: sql<string>`COALESCE(${accessEventsTable.doorName}, 'Unknown')`,
      entries: sql<number>`COUNT(*) FILTER (WHERE ${accessEventsTable.outcome} = 'granted')::int`,
      // exits require a dedicated exit reader on the door — currently 0 unless hardware supports it
      exits: sql<number>`0::int`,
      denied: sql<number>`COUNT(*) FILTER (WHERE ${accessEventsTable.outcome} = 'denied')::int`,
      total: sql<number>`COUNT(*)::int`,
    })
    .from(accessEventsTable)
    .where(and(...filters.conditions))
    .groupBy(
      sql`date_trunc(${granSql}, ${accessEventsTable.eventTimestamp})`,
      sql`COALESCE(${accessEventsTable.doorName}, 'Unknown')`,
    )
    .orderBy(sql`date_trunc(${granSql}, ${accessEventsTable.eventTimestamp})`);

  res.json({ rows });
});

// ─── GET /reports/peak-usage ──────────────────────────────────────────────────

router.get("/reports/peak-usage", async (req, res): Promise<void> => {
  const parsed = GetPeakUsageReportQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { dateFrom, dateTo, siteSlug } = parsed.data;
  const filters = await resolveFilters(siteSlug, dateFrom, dateTo);
  if (!filters.ok) {
    res.status(filters.status).json({ error: filters.error });
    return;
  }

  const cells = await db
    .select({
      hour: sql<number>`EXTRACT(HOUR FROM ${accessEventsTable.eventTimestamp})::int`,
      dayOfWeek: sql<number>`EXTRACT(DOW FROM ${accessEventsTable.eventTimestamp})::int`,
      doorName: sql<string>`COALESCE(${accessEventsTable.doorName}, 'Unknown')`,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(accessEventsTable)
    .where(and(...filters.conditions))
    .groupBy(
      sql`EXTRACT(HOUR FROM ${accessEventsTable.eventTimestamp})`,
      sql`EXTRACT(DOW FROM ${accessEventsTable.eventTimestamp})`,
      sql`COALESCE(${accessEventsTable.doorName}, 'Unknown')`,
    )
    .orderBy(
      sql`COALESCE(${accessEventsTable.doorName}, 'Unknown')`,
      sql`EXTRACT(DOW FROM ${accessEventsTable.eventTimestamp})`,
      sql`EXTRACT(HOUR FROM ${accessEventsTable.eventTimestamp})`,
    );

  const gates = [...new Set(cells.map((c) => c.doorName))].sort();
  res.json({ cells, gates });
});

// ─── GET /reports/credential-breakdown ───────────────────────────────────────

router.get("/reports/credential-breakdown", async (req, res): Promise<void> => {
  const parsed = GetCredentialBreakdownReportQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { dateFrom, dateTo, siteSlug } = parsed.data;
  const filters = await resolveFilters(siteSlug, dateFrom, dateTo);
  if (!filters.ok) {
    res.status(filters.status).json({ error: filters.error });
    return;
  }

  const items = await db
    .select({
      credentialType: sql<string>`COALESCE(${accessEventsTable.credentialType}, 'unknown')`,
      granted: sql<number>`COUNT(*) FILTER (WHERE ${accessEventsTable.outcome} = 'granted')::int`,
      denied: sql<number>`COUNT(*) FILTER (WHERE ${accessEventsTable.outcome} = 'denied')::int`,
      total: sql<number>`COUNT(*)::int`,
    })
    .from(accessEventsTable)
    .where(and(...filters.conditions))
    .groupBy(sql`COALESCE(${accessEventsTable.credentialType}, 'unknown')`)
    .orderBy(sql`COUNT(*) DESC`);

  res.json({ items });
});

// ─── GET /reports/resident-history ───────────────────────────────────────────

router.get("/reports/resident-history", async (req, res): Promise<void> => {
  const parsed = GetResidentHistoryReportQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const isBoard = req.authUser?.role === "board";
  const { dateFrom, dateTo, siteSlug, residentId, limit, offset } = parsed.data;
  // Board users cannot search by resident name (would leak PII via timing)
  const search = isBoard ? undefined : parsed.data.search;

  const filters = await resolveFilters(siteSlug, dateFrom, dateTo);
  if (!filters.ok) {
    res.status(filters.status).json({ error: filters.error });
    return;
  }

  const { conditions } = filters;

  if (residentId !== undefined) {
    conditions.push(eq(accessEventsTable.residentId, residentId));
  }
  if (search) {
    conditions.push(
      sql`(${residentsTable.firstName} || ' ' || ${residentsTable.lastName}) ILIKE ${"%" + search + "%"}`,
    );
  }

  const where = and(...conditions);

  // Board users see anonymized resident identifier instead of full name
  const residentNameExpr = isBoard
    ? sql<string | null>`'Resident #' || ${accessEventsTable.residentId}::text`
    : sql<string | null>`${residentsTable.firstName} || ' ' || ${residentsTable.lastName}`;

  const [events, [{ total }]] = await Promise.all([
    db
      .select({
        id: accessEventsTable.id,
        residentId: accessEventsTable.residentId,
        residentName: residentNameExpr,
        siteName: unifiSitesTable.name,
        doorName: accessEventsTable.doorName,
        eventTimestamp: accessEventsTable.eventTimestamp,
        credentialType: accessEventsTable.credentialType,
        outcome: accessEventsTable.outcome,
      })
      .from(accessEventsTable)
      .leftJoin(residentsTable, eq(accessEventsTable.residentId, residentsTable.id))
      .innerJoin(unifiSitesTable, eq(accessEventsTable.siteId, unifiSitesTable.id))
      .where(where)
      .orderBy(desc(accessEventsTable.eventTimestamp))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: sql<number>`COUNT(*)::int` })
      .from(accessEventsTable)
      .leftJoin(residentsTable, eq(accessEventsTable.residentId, residentsTable.id))
      .innerJoin(unifiSitesTable, eq(accessEventsTable.siteId, unifiSitesTable.id))
      .where(where),
  ]);

  res.json({ events, total, limit, offset });
});

// ─── GET /reports/anomalies ───────────────────────────────────────────────────

router.get("/reports/anomalies", async (req, res): Promise<void> => {
  const parsed = GetAnomalyReportQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const isBoard = req.authUser?.role === "board";
  const { dateFrom, dateTo, siteSlug, quietHourStart, quietHourEnd } = parsed.data;
  const filters = await resolveFilters(siteSlug, dateFrom, dateTo);
  if (!filters.ok) {
    res.status(filters.status).json({ error: filters.error });
    return;
  }

  // Build the after-hours hour filter — handle overnight wrap (e.g. 22–5 means >= 22 OR <= 5)
  const afterHoursHourFilter =
    quietHourStart > quietHourEnd
      ? sql`(EXTRACT(HOUR FROM ${accessEventsTable.eventTimestamp}) >= ${quietHourStart} OR EXTRACT(HOUR FROM ${accessEventsTable.eventTimestamp}) <= ${quietHourEnd})`
      : sql`(EXTRACT(HOUR FROM ${accessEventsTable.eventTimestamp}) >= ${quietHourStart} AND EXTRACT(HOUR FROM ${accessEventsTable.eventTimestamp}) <= ${quietHourEnd})`;

  const deniedConditions = and(...filters.conditions, eq(accessEventsTable.outcome, "denied"))!;
  const afterHoursConditions = and(
    ...filters.conditions,
    eq(accessEventsTable.outcome, "granted"),
    afterHoursHourFilter,
  )!;

  // Board users see anonymized resident identifier instead of full name
  const residentNameExpr = isBoard
    ? sql<string | null>`'Resident #' || ${accessEventsTable.residentId}::text`
    : sql<string | null>`${residentsTable.firstName} || ' ' || ${residentsTable.lastName}`;

  const selectCols = {
    id: accessEventsTable.id,
    residentId: accessEventsTable.residentId,
    residentName: residentNameExpr,
    siteName: unifiSitesTable.name,
    doorName: accessEventsTable.doorName,
    eventTimestamp: accessEventsTable.eventTimestamp,
    credentialType: accessEventsTable.credentialType,
    outcome: accessEventsTable.outcome,
  };

  const countCol = { count: sql<number>`COUNT(*)::int` };

  // Run true aggregate counts independently from the display-row limit
  const [
    [deniedCountRow],
    [afterHoursCountRow],
    deniedRows,
    afterHoursRows,
  ] = await Promise.all([
    db.select(countCol).from(accessEventsTable).where(deniedConditions),
    db.select(countCol).from(accessEventsTable).where(afterHoursConditions),
    db
      .select(selectCols)
      .from(accessEventsTable)
      .leftJoin(residentsTable, eq(accessEventsTable.residentId, residentsTable.id))
      .innerJoin(unifiSitesTable, eq(accessEventsTable.siteId, unifiSitesTable.id))
      .where(deniedConditions)
      .orderBy(desc(accessEventsTable.eventTimestamp))
      .limit(200),
    db
      .select(selectCols)
      .from(accessEventsTable)
      .leftJoin(residentsTable, eq(accessEventsTable.residentId, residentsTable.id))
      .innerJoin(unifiSitesTable, eq(accessEventsTable.siteId, unifiSitesTable.id))
      .where(afterHoursConditions)
      .orderBy(desc(accessEventsTable.eventTimestamp))
      .limit(200),
  ]);

  const items = [
    ...deniedRows.map((r) => ({ ...r, type: "denied" as const })),
    ...afterHoursRows.map((r) => ({ ...r, type: "after_hours" as const })),
  ].sort(
    (a, b) =>
      new Date(b.eventTimestamp).getTime() - new Date(a.eventTimestamp).getTime(),
  );

  res.json({
    items,
    deniedCount: deniedCountRow?.count ?? 0,
    afterHoursCount: afterHoursCountRow?.count ?? 0,
  });
});

export default router;
