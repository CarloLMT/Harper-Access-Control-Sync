import { Router, type IRouter, type Request, type Response } from "express";
import { eq, desc, and, isNull } from "drizzle-orm";
import { db, residentsTable, vehiclesTable, credentialsTable, residentAccessPoliciesTable, activityLogsTable } from "@workspace/db";
import { GetRecentActivityQueryParams } from "@workspace/api-zod";
import { sql } from "drizzle-orm";
import { isBuiltinAdmin } from "../lib/admin-access";

const router: IRouter = Router();

router.get("/dashboard/stats", async (_req, res): Promise<void> => {
  const residents = await db
    .select()
    .from(residentsTable)
    .where(isNull(residentsTable.archivedAt));

  const byRole = { resident: 0, staff: 0, vendor: 0, guest: 0 };
  let synced = 0, pending = 0, error = 0;

  for (const r of residents) {
    byRole[r.role]++;
    if (r.syncStatus === "synced") synced++;
    else if (r.syncStatus === "pending") pending++;
    else if (r.syncStatus === "error") error++;
  }

  const [{ count: vehicleCount }] = await db.select({ count: sql<number>`count(*)::int` }).from(vehiclesTable);
  const [{ count: credCount }] = await db.select({ count: sql<number>`count(*)::int` }).from(credentialsTable);

  // Pending self-registrations awaiting staff review: self-registered via form, not yet entered the sync pipeline, not archived
  const [{ count: pendingRegistrations }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(residentsTable)
    .where(
      and(
        eq(residentsTable.selfRegistered, true),
        sql`${residentsTable.syncStatus} IN ('not_synced', 'error')`,
        isNull(residentsTable.archivedAt),
      ),
    );

  // Count residents per location based on assigned access policies
  const locationRows = await db.execute(sql`
    SELECT ap.location, COUNT(DISTINCT rap.resident_id)::int as count
    FROM resident_access_policies rap
    JOIN access_policies ap ON ap.id = rap.policy_id
    GROUP BY ap.location
  `);

  const byLocation = (locationRows.rows as { location: string; count: number }[]).map((row) => ({
    location: row.location,
    count: row.count,
  }));

  res.json({
    totalResidents: residents.length,
    activeResidents: residents.filter((r) => r.syncStatus === "synced").length,
    totalVehicles: vehicleCount,
    totalCredentials: credCount,
    syncedCount: synced,
    pendingSyncCount: pending,
    errorCount: error,
    pendingRegistrations,
    byRole,
    byLocation,
  });
});

type ActivityLog = typeof activityLogsTable.$inferSelect;

export function createDashboardActivityHandler(
  loadActivity: (limit: number) => Promise<ActivityLog[]> = (limit) =>
    db.select().from(activityLogsTable).orderBy(desc(activityLogsTable.createdAt)).limit(limit),
) {
  return async (req: Request, res: Response): Promise<void> => {
    if (!req.authUser) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!isBuiltinAdmin(req.authUser)) {
      res.json([]);
      return;
    }

    const parsed = GetRecentActivityQueryParams.safeParse(req.query);
    const limit = parsed.success ? (parsed.data.limit ?? 20) : 20;
    res.json(await loadActivity(limit));
  };
}

router.get("/dashboard/activity", createDashboardActivityHandler());

export default router;
