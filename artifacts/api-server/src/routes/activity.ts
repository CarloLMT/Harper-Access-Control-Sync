import { Router, type IRouter } from "express";
import { and, desc, gte, ilike, lte, eq, sql } from "drizzle-orm";
import { db, activityLogsTable } from "@workspace/db";
import { requireStaff } from "../middleware/auth";

const router: IRouter = Router();

function buildWhere(q: {
  search?: string;
  entityType?: string;
  action?: string;
  performedBy?: string;
  from?: string;
  to?: string;
}) {
  const conditions = [];
  if (q.search) conditions.push(ilike(activityLogsTable.entityName, `%${q.search}%`));
  if (q.entityType) conditions.push(eq(activityLogsTable.entityType, q.entityType as "resident" | "vehicle" | "credential" | "policy"));
  if (q.action) conditions.push(eq(activityLogsTable.action, q.action as "created" | "updated" | "deleted" | "synced" | "sync_failed" | "policy_assigned" | "policy_removed"));
  if (q.performedBy) conditions.push(ilike(activityLogsTable.performedBy, `%${q.performedBy}%`));
  if (q.from) conditions.push(gte(activityLogsTable.createdAt, new Date(q.from)));
  if (q.to) conditions.push(lte(activityLogsTable.createdAt, new Date(q.to)));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

// GET /activity — paginated audit log
router.get("/activity", requireStaff, async (req, res): Promise<void> => {
  const q = req.query as Record<string, string | undefined>;
  const page = Math.max(1, parseInt(q["page"] ?? "1", 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(q["limit"] ?? "50", 10) || 50));
  const offset = (page - 1) * limit;

  const where = buildWhere({
    search: q["search"],
    entityType: q["entityType"],
    action: q["action"],
    performedBy: q["performedBy"],
    from: q["from"],
    to: q["to"],
  });

  const [countRow] = await db
    .select({ total: sql<number>`COUNT(*)::int` })
    .from(activityLogsTable)
    .where(where);

  const entries = await db
    .select()
    .from(activityLogsTable)
    .where(where)
    .orderBy(desc(activityLogsTable.createdAt))
    .limit(limit)
    .offset(offset);

  const total = countRow?.total ?? 0;
  res.json({ entries, total, page, limit, totalPages: Math.ceil(total / limit) });
});

// GET /activity/export — CSV download
router.get("/activity/export", requireStaff, async (req, res): Promise<void> => {
  const q = req.query as Record<string, string | undefined>;

  const where = buildWhere({
    search: q["search"],
    entityType: q["entityType"],
    action: q["action"],
    performedBy: q["performedBy"],
    from: q["from"],
    to: q["to"],
  });

  const entries = await db
    .select()
    .from(activityLogsTable)
    .where(where)
    .orderBy(desc(activityLogsTable.createdAt))
    .limit(10000);

  const header = "id,timestamp,performed_by,action,entity_type,entity_name,entity_id,status,message\n";
  const rows = entries.map((e) => [
    e.id,
    e.createdAt.toISOString(),
    e.performedBy ?? "",
    e.action,
    e.entityType,
    `"${(e.entityName ?? "").replace(/"/g, '""')}"`,
    e.entityId,
    e.status,
    `"${(e.message ?? "").replace(/"/g, '""')}"`,
  ].join(",")).join("\n");

  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(header + rows);
});

export default router;
