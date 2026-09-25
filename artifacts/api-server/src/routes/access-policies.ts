import { Router, type IRouter } from "express";
import { eq, and, isNull, inArray, sql } from "drizzle-orm";
import { db, accessPoliciesTable, residentAccessPoliciesTable, residentsTable, unifiSitesTable } from "@workspace/db";
import {
  ListResidentAccessPoliciesParams,
  AssignAccessPolicyParams,
  AssignAccessPolicyBody,
  UnassignAccessPolicyParams,
  CreateAccessPolicyBody,
  UpdateAccessPolicyParams,
  UpdateAccessPolicyBody,
  DeleteAccessPolicyParams,
  BulkAssignPoliciesBody,
  BulkRemovePoliciesBody,
} from "@workspace/api-zod";
import { logActivity } from "../lib/activity";
import { createSiteClient } from "../lib/unifi";
import { logger } from "../lib/logger";
import { isBuiltinAdmin } from "../lib/admin-access";

const router: IRouter = Router();

// ─── Sync access policies from all UniFi sites ───────────────────────────────

router.post("/access-policies/sync-from-unifi", async (req, res): Promise<void> => {
  const sites = await db.select().from(unifiSitesTable);

  // Collect all unique policies across every site, keyed by unifi policy id
  const seen = new Map<string, { id: string; name: string; description?: string }>();

  await Promise.allSettled(
    sites.map(async (site) => {
      const token = process.env[site.tokenEnvKey];
      if (!token) {
        logger.warn({ siteSlug: site.slug }, "No token for site — skipping policy fetch");
        return;
      }
      try {
        const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
        const policies = await client.fetchPolicies();
        for (const p of policies) {
          if (!seen.has(p.id)) seen.set(p.id, p);
        }
        logger.info({ siteSlug: site.slug, count: policies.length }, "Fetched UniFi access policies");
      } catch (err) {
        logger.warn({ siteSlug: site.slug, err }, "Failed to fetch UniFi policies for site");
      }
    }),
  );

  // Upsert each real policy by unifi_policy_id
  let imported = 0;
  for (const p of seen.values()) {
    const existing = await db
      .select()
      .from(accessPoliciesTable)
      .where(eq(accessPoliciesTable.unifiPolicyId, p.id))
      .then((r) => r[0]);

    if (existing) {
      await db
        .update(accessPoliciesTable)
        .set({ name: p.name, description: p.description ?? null })
        .where(eq(accessPoliciesTable.id, existing.id));
    } else {
      await db.insert(accessPoliciesTable).values({
        name: p.name,
        description: p.description ?? null,
        location: "all_access",
        unifiPolicyId: p.id,
      });
      imported++;
    }
  }

  // Delete any local policies that have no unifi_policy_id (seeded/fake)
  const fakeRows = await db
    .select()
    .from(accessPoliciesTable)
    .where(isNull(accessPoliciesTable.unifiPolicyId));
  const deleted = fakeRows.length;
  if (deleted > 0) {
    for (const row of fakeRows) {
      await db.delete(accessPoliciesTable).where(eq(accessPoliciesTable.id, row.id));
    }
    logger.info({ deleted }, "Deleted unmapped (fake) access policies");
  }

  const policies = await db
    .select()
    .from(accessPoliciesTable)
    .orderBy(accessPoliciesTable.name);

  res.json({ imported, deleted, policies });
});

// ─── Access Policies CRUD ─────────────────────────────────────────────────────

router.get("/access-policies", async (req, res): Promise<void> => {
  if (!isBuiltinAdmin(req.authUser)) {
    const policies = await db.select({
      id: accessPoliciesTable.id, name: accessPoliciesTable.name,
      description: accessPoliciesTable.description, location: accessPoliciesTable.location,
    }).from(accessPoliciesTable).orderBy(accessPoliciesTable.name);
    res.json(policies);
    return;
  }
  const syncedSite = typeof req.query.syncedSite === "string" ? req.query.syncedSite : undefined;

  if (syncedSite) {
    const slugs = syncedSite.split(",").map((s) => s.trim()).filter(Boolean);
    if (slugs.length > 0) {
      const slugsCsv = slugs.join(",");
      // Find residents whose synced sites are entirely within the selected set
      const qualifyingResidents = await db
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(
          and(
            // Must be synced to at least one of the selected sites
            sql`exists (
              select 1 from resident_unifi_accounts rua
              inner join unifi_sites us on us.id = rua.site_id
              where rua.resident_id = ${residentsTable.id}
                and rua.sync_status = 'synced'
                and us.slug = any(string_to_array(${slugsCsv}, ','))
            )`,
            // Must NOT be synced to any site outside the selected set
            sql`not exists (
              select 1 from resident_unifi_accounts rua_excl
              inner join unifi_sites us_excl on us_excl.id = rua_excl.site_id
              where rua_excl.resident_id = ${residentsTable.id}
                and rua_excl.sync_status = 'synced'
                and us_excl.slug != all(string_to_array(${slugsCsv}, ','))
            )`,
          ),
        );

      const residentIds = qualifyingResidents.map((r) => r.id);
      if (residentIds.length === 0) {
        res.json([]);
        return;
      }

      // Find distinct policies assigned to those residents
      const assigned = await db
        .selectDistinct({ policyId: residentAccessPoliciesTable.policyId })
        .from(residentAccessPoliciesTable)
        .where(inArray(residentAccessPoliciesTable.residentId, residentIds));

      const policyIds = assigned.map((r) => r.policyId);
      if (policyIds.length === 0) {
        res.json([]);
        return;
      }

      const policies = await db
        .select()
        .from(accessPoliciesTable)
        .where(inArray(accessPoliciesTable.id, policyIds))
        .orderBy(accessPoliciesTable.name);

      res.json(policies);
      return;
    }
  }

  const policies = await db.select().from(accessPoliciesTable).orderBy(accessPoliciesTable.name);
  res.json(policies);
});

router.post("/access-policies", async (req, res): Promise<void> => {
  const parsed = CreateAccessPolicyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // If no UniFi policy ID was explicitly provided, create the policy on all
  // configured UniFi sites and capture the first returned UUID.
  let unifiPolicyId = parsed.data.unifiPolicyId ?? null;
  if (!unifiPolicyId) {
    const sites = await db.select().from(unifiSitesTable);
    for (const site of sites) {
      const token = process.env[site.tokenEnvKey];
      if (!token) continue;
      try {
        const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
        const created = await client.createPolicy(parsed.data.name, parsed.data.description ?? undefined);
        if (created?.id && !unifiPolicyId) unifiPolicyId = created.id;
        logger.info({ siteSlug: site.slug, policyId: created?.id }, "Created access policy on UniFi site");
      } catch (err) {
        logger.warn({ siteSlug: site.slug, err }, "Failed to create access policy on UniFi site — skipping");
      }
    }
  }

  const [policy] = await db.insert(accessPoliciesTable).values({
    ...parsed.data,
    description: parsed.data.description ?? null,
    unifiPolicyId,
  }).returning();

  await logActivity("policy", policy.id, policy.name, "created", "success", undefined, req.authUser?.displayName);
  res.status(201).json(policy);
});

router.patch("/access-policies/:id", async (req, res): Promise<void> => {
  const params = UpdateAccessPolicyParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateAccessPolicyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [policy] = await db.update(accessPoliciesTable).set(parsed.data).where(eq(accessPoliciesTable.id, params.data.id)).returning();
  if (!policy) {
    res.status(404).json({ error: "Access policy not found" });
    return;
  }

  await logActivity("policy", policy.id, policy.name, "updated", "success", undefined, req.authUser?.displayName);
  res.json(policy);
});

router.delete("/access-policies/:id", async (req, res): Promise<void> => {
  const params = DeleteAccessPolicyParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [policy] = await db.select().from(accessPoliciesTable).where(eq(accessPoliciesTable.id, params.data.id));
  if (!policy) {
    res.status(404).json({ error: "Access policy not found" });
    return;
  }

  await db.delete(accessPoliciesTable).where(eq(accessPoliciesTable.id, params.data.id));
  await logActivity("policy", policy.id, policy.name, "deleted", "info", undefined, req.authUser?.displayName);
  res.sendStatus(204);
});

// ─── Resident ↔ Policy assignments ───────────────────────────────────────────

router.get("/residents/:id/access-policies", async (req, res): Promise<void> => {
  const params = ListResidentAccessPoliciesParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const rows = await db
    .select({ rap: residentAccessPoliciesTable, policy: accessPoliciesTable })
    .from(residentAccessPoliciesTable)
    .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
    .where(eq(residentAccessPoliciesTable.residentId, params.data.id));

  res.json(rows.map((r) => ({
    id: r.rap.id,
    residentId: r.rap.residentId,
    policyId: r.rap.policyId,
    policy: r.policy,
    assignedAt: r.rap.assignedAt,
  })));
});

router.post("/residents/dedup-policies", async (req, res): Promise<void> => {
  // Find all (residentId, policyId) pairs that have more than one row, keep the
  // lowest id for each pair and delete the rest.
  const duplicates = await db.execute(sql`
    SELECT id
    FROM resident_access_policies
    WHERE id NOT IN (
      SELECT MIN(id)
      FROM resident_access_policies
      GROUP BY resident_id, policy_id
    )
  `);

  const dupIds = duplicates.rows.map((r: any) => r.id as number);

  if (dupIds.length === 0) {
    res.json({ removed: 0, affectedResidents: 0 });
    return;
  }

  // Find which residents are affected before deleting
  const affectedRows = await db
    .select({ residentId: residentAccessPoliciesTable.residentId })
    .from(residentAccessPoliciesTable)
    .where(inArray(residentAccessPoliciesTable.id, dupIds));

  const affectedResidentIds = [...new Set(affectedRows.map((r) => r.residentId))];

  await db
    .delete(residentAccessPoliciesTable)
    .where(inArray(residentAccessPoliciesTable.id, dupIds));

  // Intentionally NOT marking affected residents as pending — the duplicate only
  // existed in the database. The sync engine already deduplicates policy IDs
  // before sending them to UniFi, so UniFi's state is already correct. No
  // re-sync is needed.

  logger.info({ removed: dupIds.length, affectedResidents: affectedResidentIds.length }, "Removed duplicate policy assignments");
  res.json({ removed: dupIds.length, affectedResidents: affectedResidentIds.length });
});

router.post("/residents/bulk-remove-policies", async (req, res): Promise<void> => {
  const parsed = BulkRemovePoliciesBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const { residentIds, policyIds } = parsed.data;

  const result = await db
    .delete(residentAccessPoliciesTable)
    .where(
      and(
        inArray(residentAccessPoliciesTable.residentId, residentIds),
        inArray(residentAccessPoliciesTable.policyId, policyIds),
      )
    )
    .returning({ id: residentAccessPoliciesTable.id });

  if (result.length > 0) {
    await db
      .update(residentsTable)
      .set({ hasPendingChanges: true })
      .where(inArray(residentsTable.id, residentIds));
  }

  res.json({ removed: result.length });
});

router.post("/residents/bulk-assign-policies", async (req, res): Promise<void> => {
  const parsed = BulkAssignPoliciesBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const { residentIds, policyIds } = parsed.data;

  const values = residentIds.flatMap((rId) =>
    policyIds.map((pId) => ({ residentId: rId, policyId: pId }))
  );

  const inserted = await db
    .insert(residentAccessPoliciesTable)
    .values(values)
    .onConflictDoNothing()
    .returning({ id: residentAccessPoliciesTable.id });

  if (inserted.length > 0) {
    await db
      .update(residentsTable)
      .set({ hasPendingChanges: true })
      .where(inArray(residentsTable.id, residentIds));
  }

  res.json({ assigned: inserted.length, skipped: values.length - inserted.length });
});

router.post("/residents/:id/access-policies", async (req, res): Promise<void> => {
  const params = AssignAccessPolicyParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = AssignAccessPolicyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [resident] = await db.select().from(residentsTable).where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const [policy] = await db.select().from(accessPoliciesTable).where(eq(accessPoliciesTable.id, parsed.data.policyId));
  if (!policy) {
    res.status(404).json({ error: "Access policy not found" });
    return;
  }

  const [existing] = await db
    .select({ id: residentAccessPoliciesTable.id })
    .from(residentAccessPoliciesTable)
    .where(
      and(
        eq(residentAccessPoliciesTable.residentId, params.data.id),
        eq(residentAccessPoliciesTable.policyId, parsed.data.policyId),
      ),
    );

  if (existing) {
    res.status(409).json({ error: `${policy.name} is already assigned to this resident` });
    return;
  }

  const [rap] = await db.insert(residentAccessPoliciesTable).values({
    residentId: params.data.id,
    policyId: parsed.data.policyId,
  }).returning();

  await db.update(residentsTable).set({ hasPendingChanges: true }).where(eq(residentsTable.id, params.data.id));
  await logActivity("policy", policy.id, `${policy.name} → ${resident.firstName} ${resident.lastName}`, "policy_assigned", "success", undefined, req.authUser?.displayName);

  res.status(201).json({ id: rap.id, residentId: rap.residentId, policyId: rap.policyId, policy, assignedAt: rap.assignedAt });
});

router.delete("/residents/:id/access-policies/:policyId", async (req, res): Promise<void> => {
  const params = UnassignAccessPolicyParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [existing] = await db
    .select()
    .from(residentAccessPoliciesTable)
    .where(
      and(
        eq(residentAccessPoliciesTable.residentId, params.data.id),
        eq(residentAccessPoliciesTable.policyId, params.data.policyId)
      )
    );

  if (!existing) {
    res.status(404).json({ error: "Assignment not found" });
    return;
  }

  await db.delete(residentAccessPoliciesTable)
    .where(eq(residentAccessPoliciesTable.id, existing.id));

  await db.update(residentsTable).set({ hasPendingChanges: true }).where(eq(residentsTable.id, params.data.id));
  res.sendStatus(204);
});

export default router;
