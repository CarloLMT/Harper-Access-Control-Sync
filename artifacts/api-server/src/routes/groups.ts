import { Router, type IRouter } from "express";
import { eq, and, inArray } from "drizzle-orm";
import { db, groupsTable, residentGroupsTable, residentsTable, unifiSitesTable } from "@workspace/db";
import {
  CreateGroupBody,
  UpdateGroupParams,
  UpdateGroupBody,
  DeleteGroupParams,
  ListResidentGroupsParams,
  AddResidentToGroupParams,
  AddResidentToGroupBody,
  RemoveResidentFromGroupParams,
  BulkAssignGroupsBody,
} from "@workspace/api-zod";
import { createSiteClient } from "../lib/unifi";
import { isBuiltinAdmin } from "../lib/admin-access";

const router: IRouter = Router();

// ─── Sync groups from all UniFi sites ─────────────────────────────────────────

router.post("/groups/sync", async (req, res): Promise<void> => {
  const sites = await db.select().from(unifiSitesTable);

  // Collect unique groups across all sites, keyed by unifi group id
  const seen = new Map<string, { id: string; name: string }>();

  await Promise.allSettled(
    sites.map(async (site) => {
      const token = process.env[site.tokenEnvKey];
      if (!token) {
        req.log.warn({ siteSlug: site.slug }, "No token for site — skipping group fetch");
        return;
      }
      try {
        const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
        const groups = await client.listUserGroups();
        for (const g of groups) {
          if (!seen.has(g.id)) seen.set(g.id, { id: g.id, name: g.name });
        }
        req.log.info({ siteSlug: site.slug, count: groups.length }, "Fetched UniFi groups");
      } catch (err) {
        req.log.warn({ siteSlug: site.slug, err }, "Failed to fetch UniFi groups for site");
      }
    }),
  );

  let created = 0;
  let updated = 0;

  for (const g of seen.values()) {
    const existing = await db
      .select()
      .from(groupsTable)
      .where(eq(groupsTable.unifiGroupId, g.id))
      .limit(1);

    if (existing[0]) {
      await db.update(groupsTable)
        .set({ name: g.name })
        .where(eq(groupsTable.id, existing[0].id));
      updated++;
    } else {
      // Also check by name to avoid duplicates from manual creation
      const byName = await db
        .select()
        .from(groupsTable)
        .where(eq(groupsTable.name, g.name))
        .limit(1);

      if (byName[0]) {
        await db.update(groupsTable)
          .set({ unifiGroupId: g.id })
          .where(eq(groupsTable.id, byName[0].id));
        updated++;
      } else {
        await db.insert(groupsTable).values({ name: g.name, unifiGroupId: g.id });
        created++;
      }
    }
  }

  const groups = await db.select().from(groupsTable).orderBy(groupsTable.name);
  req.log.info({ created, updated }, "Groups sync complete");
  res.json({ created, updated, groups });
});

// ─── Groups CRUD ──────────────────────────────────────────────────────────────

router.get("/groups", async (req, res): Promise<void> => {
  const groups = await db.select().from(groupsTable).orderBy(groupsTable.name);
  res.json(isBuiltinAdmin(req.authUser) ? groups : groups.map(({ id, name, description }) => ({ id, name, description })));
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

router.post("/residents/bulk-assign-groups", async (req, res): Promise<void> => {
  const parsed = BulkAssignGroupsBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const { residentIds, groupIds } = parsed.data;

  const values = residentIds.flatMap((rId) =>
    groupIds.map((gId) => ({ residentId: rId, groupId: gId }))
  );

  const inserted = await db
    .insert(residentGroupsTable)
    .values(values)
    .onConflictDoNothing()
    .returning({ residentId: residentGroupsTable.residentId });

  if (inserted.length > 0) {
    await db
      .update(residentsTable)
      .set({ syncStatus: "pending" })
      .where(inArray(residentsTable.id, residentIds));
  }

  res.json({ assigned: inserted.length, skipped: values.length - inserted.length });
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
