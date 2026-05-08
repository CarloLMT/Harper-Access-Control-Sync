import { Router, type IRouter } from "express";
import { eq, and } from "drizzle-orm";
import { db, accessPoliciesTable, residentAccessPoliciesTable, residentsTable } from "@workspace/db";
import {
  ListResidentAccessPoliciesParams,
  AssignAccessPolicyParams,
  AssignAccessPolicyBody,
  UnassignAccessPolicyParams,
  CreateAccessPolicyBody,
  UpdateAccessPolicyParams,
  UpdateAccessPolicyBody,
  DeleteAccessPolicyParams,
} from "@workspace/api-zod";
import { logActivity } from "../lib/activity";

const router: IRouter = Router();

// ─── Access Policies CRUD ─────────────────────────────────────────────────────

router.get("/access-policies", async (_req, res): Promise<void> => {
  const policies = await db.select().from(accessPoliciesTable).orderBy(accessPoliciesTable.name);
  res.json(policies);
});

router.post("/access-policies", async (req, res): Promise<void> => {
  const parsed = CreateAccessPolicyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [policy] = await db.insert(accessPoliciesTable).values({
    ...parsed.data,
    description: parsed.data.description ?? null,
    unifiPolicyId: parsed.data.unifiPolicyId ?? null,
  }).returning();

  await logActivity("policy", policy.id, policy.name, "created", "success");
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

  await logActivity("policy", policy.id, policy.name, "updated", "success");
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
  await logActivity("policy", policy.id, policy.name, "deleted", "info");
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

  const [rap] = await db.insert(residentAccessPoliciesTable).values({
    residentId: params.data.id,
    policyId: parsed.data.policyId,
  }).returning();

  await db.update(residentsTable).set({ syncStatus: "pending" }).where(eq(residentsTable.id, params.data.id));
  await logActivity("policy", policy.id, `${policy.name} → ${resident.firstName} ${resident.lastName}`, "policy_assigned", "success");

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

  await db.update(residentsTable).set({ syncStatus: "pending" }).where(eq(residentsTable.id, params.data.id));
  res.sendStatus(204);
});

export default router;
