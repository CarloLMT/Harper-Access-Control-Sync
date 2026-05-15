import { Router, type IRouter } from "express";
import { eq, and } from "drizzle-orm";
import { db, groupsTable, residentGroupsTable, residentsTable } from "@workspace/db";
import {
  CreateGroupBody,
  UpdateGroupParams,
  UpdateGroupBody,
  DeleteGroupParams,
  ListResidentGroupsParams,
  AddResidentToGroupParams,
  AddResidentToGroupBody,
  RemoveResidentFromGroupParams,
} from "@workspace/api-zod";

const router: IRouter = Router();

// ─── Groups CRUD ──────────────────────────────────────────────────────────────

router.get("/groups", async (_req, res): Promise<void> => {
  const groups = await db.select().from(groupsTable).orderBy(groupsTable.name);
  res.json(groups);
});

router.post("/groups", async (req, res): Promise<void> => {
  const parsed = CreateGroupBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [group] = await db.insert(groupsTable).values({
    name: parsed.data.name,
    description: parsed.data.description ?? null,
    unifiGroupId: parsed.data.unifiGroupId ?? null,
  }).returning();
  res.status(201).json(group);
});

router.patch("/groups/:id", async (req, res): Promise<void> => {
  const params = UpdateGroupParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }
  const parsed = UpdateGroupBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [group] = await db.update(groupsTable)
    .set({ ...parsed.data })
    .where(eq(groupsTable.id, params.data.id))
    .returning();
  if (!group) { res.status(404).json({ error: "Group not found" }); return; }
  res.json(group);
});

router.delete("/groups/:id", async (req, res): Promise<void> => {
  const params = DeleteGroupParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }
  const [deleted] = await db.delete(groupsTable).where(eq(groupsTable.id, params.data.id)).returning();
  if (!deleted) { res.status(404).json({ error: "Group not found" }); return; }
  res.status(204).send();
});

// ─── Resident ↔ Group ─────────────────────────────────────────────────────────

router.get("/residents/:id/groups", async (req, res): Promise<void> => {
  const params = ListResidentGroupsParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }

  const rows = await db
    .select({ group: groupsTable })
    .from(residentGroupsTable)
    .innerJoin(groupsTable, eq(residentGroupsTable.groupId, groupsTable.id))
    .where(eq(residentGroupsTable.residentId, params.data.id))
    .orderBy(groupsTable.name);

  res.json(rows.map(r => r.group));
});

router.post("/residents/:id/groups", async (req, res): Promise<void> => {
  const params = AddResidentToGroupParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }
  const parsed = AddResidentToGroupBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const resident = await db.select().from(residentsTable).where(eq(residentsTable.id, params.data.id)).limit(1);
  if (!resident[0]) { res.status(404).json({ error: "Resident not found" }); return; }

  const group = await db.select().from(groupsTable).where(eq(groupsTable.id, parsed.data.groupId)).limit(1);
  if (!group[0]) { res.status(404).json({ error: "Group not found" }); return; }

  await db.insert(residentGroupsTable)
    .values({ residentId: params.data.id, groupId: parsed.data.groupId })
    .onConflictDoNothing();

  res.status(201).json(group[0]);
});

router.delete("/residents/:id/groups/:groupId", async (req, res): Promise<void> => {
  const params = RemoveResidentFromGroupParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }

  const [deleted] = await db.delete(residentGroupsTable)
    .where(and(
      eq(residentGroupsTable.residentId, params.data.id),
      eq(residentGroupsTable.groupId, params.data.groupId),
    ))
    .returning();
  if (!deleted) { res.status(404).json({ error: "Assignment not found" }); return; }
  res.status(204).send();
});

export default router;
