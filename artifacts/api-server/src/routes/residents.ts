import { Router, type IRouter } from "express";
import { eq, ilike, or, and } from "drizzle-orm";
import { db, residentsTable, vehiclesTable, credentialsTable, residentAccessPoliciesTable, accessPoliciesTable } from "@workspace/db";
import {
  ListResidentsQueryParams,
  CreateResidentBody,
  GetResidentParams,
  UpdateResidentParams,
  UpdateResidentBody,
  DeleteResidentParams,
  SyncResidentParams,
} from "@workspace/api-zod";
import { syncResidentToUnifi, isUnifiConfigured } from "../lib/unifi";
import { logActivity } from "../lib/activity";

const router: IRouter = Router();

router.get("/residents", async (req, res): Promise<void> => {
  const parsed = ListResidentsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { search, role, syncStatus } = parsed.data;

  let query = db.select().from(residentsTable).$dynamic();

  const conditions = [];
  if (search) {
    conditions.push(
      or(
        ilike(residentsTable.firstName, `%${search}%`),
        ilike(residentsTable.lastName, `%${search}%`),
        ilike(residentsTable.email, `%${search}%`),
        ilike(residentsTable.phone, `%${search}%`),
        ilike(residentsTable.unitNumber, `%${search}%`)
      )
    );
  }
  if (role) {
    conditions.push(eq(residentsTable.role, role as "resident" | "staff" | "vendor" | "guest"));
  }
  if (syncStatus) {
    conditions.push(eq(residentsTable.syncStatus, syncStatus as "not_synced" | "pending" | "synced" | "error"));
  }

  if (conditions.length > 0) {
    query = query.where(and(...conditions));
  }

  const residents = await query.orderBy(residentsTable.lastName);
  res.json(residents);
});

router.post("/residents", async (req, res): Promise<void> => {
  const parsed = CreateResidentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [resident] = await db.insert(residentsTable).values(parsed.data).returning();
  await logActivity("resident", resident.id, `${resident.firstName} ${resident.lastName}`, "created", "success");
  res.status(201).json(resident);
});

router.get("/residents/:id", async (req, res): Promise<void> => {
  const params = GetResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db.select().from(residentsTable).where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const vehicles = await db.select().from(vehiclesTable).where(eq(vehiclesTable.residentId, params.data.id));
  const credentials = await db.select().from(credentialsTable).where(eq(credentialsTable.residentId, params.data.id));
  const policyRows = await db
    .select({ rap: residentAccessPoliciesTable, policy: accessPoliciesTable })
    .from(residentAccessPoliciesTable)
    .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
    .where(eq(residentAccessPoliciesTable.residentId, params.data.id));

  const accessPolicies = policyRows.map((row) => ({
    id: row.rap.id,
    residentId: row.rap.residentId,
    policyId: row.rap.policyId,
    policy: row.policy,
    assignedAt: row.rap.assignedAt,
  }));

  res.json({ ...resident, vehicles, credentials, accessPolicies });
});

router.patch("/residents/:id", async (req, res): Promise<void> => {
  const params = UpdateResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateResidentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [resident] = await db
    .update(residentsTable)
    .set({ ...parsed.data, syncStatus: "pending" })
    .where(eq(residentsTable.id, params.data.id))
    .returning();

  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  await logActivity("resident", resident.id, `${resident.firstName} ${resident.lastName}`, "updated", "success");
  res.json(resident);
});

router.delete("/residents/:id", async (req, res): Promise<void> => {
  const params = DeleteResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db.select().from(residentsTable).where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  await db.delete(residentsTable).where(eq(residentsTable.id, params.data.id));
  await logActivity("resident", resident.id, `${resident.firstName} ${resident.lastName}`, "deleted", "info");
  res.sendStatus(204);
});

router.post("/residents/:id/sync", async (req, res): Promise<void> => {
  const params = SyncResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db.select().from(residentsTable).where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  if (!isUnifiConfigured()) {
    const syncedAt = new Date();
    await db.update(residentsTable)
      .set({ syncStatus: "error", syncError: "UniFi credentials not configured", syncedAt })
      .where(eq(residentsTable.id, params.data.id));
    res.json({
      success: false,
      residentId: params.data.id,
      unifiUserId: null,
      message: "UniFi credentials not configured",
      syncedAt,
    });
    return;
  }

  try {
    await db.update(residentsTable).set({ syncStatus: "pending" }).where(eq(residentsTable.id, params.data.id));
    const unifiUserId = await syncResidentToUnifi({ ...resident, phone: resident.phone ?? "" });

    // Save unifiUserId immediately so retries update rather than re-create
    await db.update(residentsTable)
      .set({ unifiUserId })
      .where(eq(residentsTable.id, params.data.id));

    const warnings: string[] = [];

    // Sync license plates (non-fatal)
    const vehicles = await db.select().from(vehiclesTable).where(eq(vehiclesTable.residentId, params.data.id));
    if (vehicles.length > 0) {
      try {
        const { assignLicensePlatesToUnifiUser } = await import("../lib/unifi");
        await assignLicensePlatesToUnifiUser(unifiUserId, vehicles.map((v) => v.licensePlate));
      } catch (err) {
        warnings.push(`license plates: ${err instanceof Error ? err.message : String(err)}`);
        req.log.warn({ unifiUserId, err }, "License plate sync failed (non-fatal)");
      }
    }

    // Sync PIN credentials (non-fatal)
    const creds = await db.select().from(credentialsTable).where(eq(credentialsTable.residentId, params.data.id));
    for (const cred of creds) {
      if (cred.type === "pin" && cred.pinValue) {
        try {
          const { assignPinToUnifiUser } = await import("../lib/unifi");
          await assignPinToUnifiUser(unifiUserId, cred.pinValue);
        } catch (err) {
          warnings.push(`PIN: ${err instanceof Error ? err.message : String(err)}`);
          req.log.warn({ unifiUserId, err }, "PIN sync failed (non-fatal)");
        }
      }
    }

    // Sync access policies (non-fatal)
    const policyRows = await db
      .select({ policy: accessPoliciesTable })
      .from(residentAccessPoliciesTable)
      .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
      .where(eq(residentAccessPoliciesTable.residentId, params.data.id));

    for (const { policy } of policyRows) {
      if (policy.unifiPolicyId) {
        try {
          const { assignPolicyToUnifiUser } = await import("../lib/unifi");
          await assignPolicyToUnifiUser(unifiUserId, policy.unifiPolicyId);
        } catch (err) {
          warnings.push(`policy ${policy.name}: ${err instanceof Error ? err.message : String(err)}`);
          req.log.warn({ unifiUserId, policyId: policy.id, err }, "Policy sync failed (non-fatal)");
        }
      }
    }

    const syncedAt = new Date();
    await db.update(residentsTable)
      .set({ syncStatus: "synced", unifiUserId, syncError: warnings.length > 0 ? warnings.join("; ") : null, syncedAt })
      .where(eq(residentsTable.id, params.data.id));

    await logActivity("resident", params.data.id, `${resident.firstName} ${resident.lastName}`, "synced", "success");

    res.json({
      success: true,
      residentId: params.data.id,
      unifiUserId,
      message: warnings.length > 0
        ? `Resident synced to UniFi (with warnings: ${warnings.join("; ")})`
        : "Resident synced to UniFi Access",
      syncedAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    const syncedAt = new Date();
    await db.update(residentsTable)
      .set({ syncStatus: "error", syncError: message, syncedAt })
      .where(eq(residentsTable.id, params.data.id));

    await logActivity("resident", params.data.id, `${resident.firstName} ${resident.lastName}`, "sync_failed", "error", message);

    res.json({ success: false, residentId: params.data.id, unifiUserId: null, message, syncedAt });
  }
});

export default router;
