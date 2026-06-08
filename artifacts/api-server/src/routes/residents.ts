import { Router, type IRouter } from "express";
import { eq, ilike, or, and, inArray, sql, isNull, isNotNull } from "drizzle-orm";
import { normalizeResidentFields } from "../lib/format";
import {
  db,
  residentsTable,
  vehiclesTable,
  credentialsTable,
  residentAccessPoliciesTable,
  accessPoliciesTable,
  unifiSitesTable,
  residentUnifiAccountsTable,
} from "@workspace/db";
import { createSiteClient } from "../lib/unifi";
import { logger } from "../lib/logger";
import {
  ListResidentsQueryParams,
  CreateResidentBody,
  GetResidentParams,
  UpdateResidentParams,
  UpdateResidentBody,
  DeleteResidentParams,
  SyncResidentParams,
  BulkDeleteResidentsBody,
  ArchiveResidentParams,
  UnarchiveResidentParams,
} from "@workspace/api-zod";
import { syncResidentFull } from "../lib/sync-engine";
import { logActivity } from "../lib/activity";

const router: IRouter = Router();

router.get("/residents", async (req, res): Promise<void> => {
  const parsed = ListResidentsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { search, role, syncStatus, hasFilter, archived, selfRegistered } = parsed.data;

  let query = db.select().from(residentsTable).$dynamic();

  const conditions = [];

  // By default only return active (non-archived) residents; pass archived="true" for the archived list
  if (archived === "true") {
    conditions.push(isNotNull(residentsTable.archivedAt));
  } else {
    conditions.push(isNull(residentsTable.archivedAt));
  }
  const trimmedSearch = search?.trim();
  if (trimmedSearch) {
    conditions.push(
      or(
        ilike(residentsTable.firstName, `%${trimmedSearch}%`),
        ilike(residentsTable.lastName, `%${trimmedSearch}%`),
        ilike(residentsTable.email, `%${trimmedSearch}%`),
        ilike(residentsTable.phone, `%${trimmedSearch}%`),
        ilike(residentsTable.unitNumber, `%${trimmedSearch}%`),
        sql`(${residentsTable.firstName} || ' ' || ${residentsTable.lastName}) ilike ${"%" + trimmedSearch + "%"}`,
      ),
    );
  }
  if (role) {
    conditions.push(
      eq(residentsTable.role, role as "resident" | "staff" | "vendor" | "guest"),
    );
  }
  if (syncStatus) {
    conditions.push(
      eq(
        residentsTable.syncStatus,
        syncStatus as "not_synced" | "pending" | "synced" | "error",
      ),
    );
  }
  if (hasFilter) {
    switch (hasFilter) {
      case "has_vehicle":
        conditions.push(sql`exists (select 1 from vehicles where vehicles.resident_id = ${residentsTable.id})`);
        break;
      case "no_vehicle":
        conditions.push(sql`not exists (select 1 from vehicles where vehicles.resident_id = ${residentsTable.id})`);
        break;
      case "has_ez_tag":
        conditions.push(sql`exists (select 1 from vehicles where vehicles.resident_id = ${residentsTable.id} and vehicles.rfid_tag is not null and vehicles.rfid_tag <> '')`);
        break;
      case "has_toll_tag":
        conditions.push(sql`exists (select 1 from vehicles where vehicles.resident_id = ${residentsTable.id} and vehicles.toll_tag_number is not null and vehicles.toll_tag_number <> '')`);
        break;
      case "has_credential":
        conditions.push(sql`exists (select 1 from credentials where credentials.resident_id = ${residentsTable.id})`);
        break;
      case "no_credential":
        conditions.push(sql`not exists (select 1 from credentials where credentials.resident_id = ${residentsTable.id})`);
        break;
    }
  }
  if (selfRegistered === "true") {
    conditions.push(eq(residentsTable.selfRegistered, true));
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

  const [resident] = await db.insert(residentsTable).values({
    unitNumber: "",
    address: "",
    email: "",
    phone: "",
    ...normalizeResidentFields(parsed.data),
  }).returning();
  await logActivity(
    "resident",
    resident.id,
    `${resident.firstName} ${resident.lastName}`,
    "created",
    "success",
    undefined,
    req.authUser?.displayName,
  );
  res.status(201).json(resident);
});

router.post("/residents/bulk-delete", async (req, res): Promise<void> => {
  const parsed = BulkDeleteResidentsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { ids } = parsed.data;

  // Fetch residents + their per-site UniFi accounts in one pass
  const residents = await db
    .select()
    .from(residentsTable)
    .where(inArray(residentsTable.id, ids));

  let deleted = 0;
  let failed = 0;

  await Promise.allSettled(
    residents.map(async (resident) => {
      try {
        // Delete from UniFi sites (only for ResiSync-originated records)
        if (resident.source !== "unifi_import") {
          const syncedAccounts = await db
            .select({
              unifiUserId: residentUnifiAccountsTable.unifiUserId,
              siteSlug: unifiSitesTable.slug,
              tokenEnvKey: unifiSitesTable.tokenEnvKey,
              bridgeHost: unifiSitesTable.bridgeHost,
            })
            .from(residentUnifiAccountsTable)
            .innerJoin(unifiSitesTable, eq(residentUnifiAccountsTable.siteId, unifiSitesTable.id))
            .where(eq(residentUnifiAccountsTable.residentId, resident.id))
            .then((rows) => rows.filter((r) => !!r.unifiUserId));

          await Promise.allSettled(
            syncedAccounts.map(async (account) => {
              const token = process.env[account.tokenEnvKey];
              if (!token) return;
              try {
                const client = createSiteClient(account.siteSlug, token, account.bridgeHost ?? undefined);
                await client.deleteUser(account.unifiUserId!);
              } catch (err) {
                logger.warn({ siteSlug: account.siteSlug, unifiUserId: account.unifiUserId, err }, "Bulk delete: UniFi user delete failed (continuing)");
              }
            }),
          );
        }

        await db.delete(residentsTable).where(eq(residentsTable.id, resident.id));
        await logActivity("resident", resident.id, `${resident.firstName} ${resident.lastName}`, "deleted", "success", undefined, req.authUser?.displayName);
        deleted++;
      } catch (err) {
        logger.error({ residentId: resident.id, err }, "Bulk delete: local delete failed");
        failed++;
      }
    }),
  );

  res.json({ deleted, failed });
});

router.get("/residents/:id", async (req, res): Promise<void> => {
  const params = GetResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const vehicles = await db
    .select()
    .from(vehiclesTable)
    .where(eq(vehiclesTable.residentId, params.data.id));
  const credentials = await db
    .select()
    .from(credentialsTable)
    .where(eq(credentialsTable.residentId, params.data.id));
  const policyRows = await db
    .select({ rap: residentAccessPoliciesTable, policy: accessPoliciesTable })
    .from(residentAccessPoliciesTable)
    .innerJoin(
      accessPoliciesTable,
      eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id),
    )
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
    .set({ ...normalizeResidentFields(parsed.data), syncStatus: "pending" })
    .where(eq(residentsTable.id, params.data.id))
    .returning();

  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  await logActivity(
    "resident",
    resident.id,
    `${resident.firstName} ${resident.lastName}`,
    "updated",
    "success",
    undefined,
    req.authUser?.displayName,
  );
  res.json(resident);
});

router.delete("/residents/:id", async (req, res): Promise<void> => {
  const params = DeleteResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  // ── Conditional UniFi delete ──────────────────────────────────────────────
  // Only delete from UniFi if the resident was created in ResiSync and synced out.
  // Residents imported from UniFi are left untouched — their record originated
  // in UniFi and should remain there regardless of local deletion.
  if (resident.source !== "unifi_import") {
    const syncedAccounts = await db
      .select({
        unifiUserId: residentUnifiAccountsTable.unifiUserId,
        siteSlug: unifiSitesTable.slug,
        tokenEnvKey: unifiSitesTable.tokenEnvKey,
        bridgeHost: unifiSitesTable.bridgeHost,
      })
      .from(residentUnifiAccountsTable)
      .innerJoin(unifiSitesTable, eq(residentUnifiAccountsTable.siteId, unifiSitesTable.id))
      .where(eq(residentUnifiAccountsTable.residentId, params.data.id))
      .then((rows) => rows.filter((r) => !!r.unifiUserId));

    if (syncedAccounts.length > 0) {
      await Promise.allSettled(
        syncedAccounts.map(async (account) => {
          const token = process.env[account.tokenEnvKey];
          if (!token) {
            logger.warn({ siteSlug: account.siteSlug }, "No token for site — skipping UniFi delete");
            return;
          }
          try {
            const client = createSiteClient(account.siteSlug, token, account.bridgeHost ?? undefined);
            await client.deleteUser(account.unifiUserId!);
            logger.info({ siteSlug: account.siteSlug, unifiUserId: account.unifiUserId }, "Deleted UniFi user");
          } catch (err) {
            logger.warn({ siteSlug: account.siteSlug, unifiUserId: account.unifiUserId, err }, "Failed to delete UniFi user — proceeding with local delete");
          }
        }),
      );
    }
  }

  // ── Local delete ──────────────────────────────────────────────────────────
  // The resident_unifi_accounts rows are cascade-deleted by the FK constraint.
  await db.delete(residentsTable).where(eq(residentsTable.id, params.data.id));
  await logActivity(
    "resident",
    resident.id,
    `${resident.firstName} ${resident.lastName}`,
    "deleted",
    "info",
    undefined,
    req.authUser?.displayName,
  );
  res.sendStatus(204);
});

// ─── Archive resident ─────────────────────────────────────────────────────────

router.post("/residents/:id/archive", async (req, res): Promise<void> => {
  const params = ArchiveResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db
    .update(residentsTable)
    .set({ archivedAt: new Date(), syncStatus: "not_synced", syncError: null })
    .where(eq(residentsTable.id, params.data.id))
    .returning();

  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  await logActivity(
    "resident",
    resident.id,
    `${resident.firstName} ${resident.lastName}`,
    "archived",
    "info",
    "Resident archived — UniFi access suspended",
    req.authUser?.displayName,
  );
  res.json(resident);
});

// ─── Restore (unarchive) resident ─────────────────────────────────────────────

router.post("/residents/:id/unarchive", async (req, res): Promise<void> => {
  const params = UnarchiveResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db
    .update(residentsTable)
    .set({ archivedAt: null, syncStatus: "not_synced", syncError: null })
    .where(eq(residentsTable.id, params.data.id))
    .returning();

  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  await logActivity(
    "resident",
    resident.id,
    `${resident.firstName} ${resident.lastName}`,
    "unarchived",
    "success",
    "Resident restored to active status",
    req.authUser?.displayName,
  );
  res.json(resident);
});

// ─── Per-site UniFi account status ───────────────────────────────────────────

router.get("/residents/:id/site-access", async (req, res): Promise<void> => {
  const params = SyncResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));
  const accounts = await db
    .select()
    .from(residentUnifiAccountsTable)
    .where(eq(residentUnifiAccountsTable.residentId, params.data.id));

  const result = sites.map((site) => {
    const account = accounts.find((a) => a.siteId === site.id);
    return {
      id: account?.id ?? 0,
      residentId: params.data.id,
      siteId: site.id,
      unifiUserId: account?.unifiUserId ?? null,
      syncStatus: account?.syncStatus ?? "not_synced",
      syncError: account?.syncError ?? null,
      syncedAt: account?.syncedAt ?? null,
      site,
    };
  });

  res.json(result);
});

// ─── Sync resident to all active sites ───────────────────────────────────────

router.post("/residents/:id/sync", async (req, res): Promise<void> => {
  const params = SyncResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const result = await syncResidentFull(params.data.id, req.log);

  res.json({
    success: result.success,
    residentId: result.residentId,
    unifiUserId: result.unifiUserId,
    message: result.message,
    syncedAt: result.syncedAt,
    siteResults: result.siteResults,
  });
});

export default router;
