import { Router, type IRouter } from "express";
import { eq, ilike, or, and } from "drizzle-orm";
import { db, residentsTable, vehiclesTable, credentialsTable, residentAccessPoliciesTable, accessPoliciesTable, unifiSitesTable, residentUnifiAccountsTable } from "@workspace/db";
import {
  ListResidentsQueryParams,
  CreateResidentBody,
  GetResidentParams,
  UpdateResidentParams,
  UpdateResidentBody,
  DeleteResidentParams,
  SyncResidentParams,
} from "@workspace/api-zod";
import { createSiteClient } from "../lib/unifi";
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

// ─── Site-access: per-site UniFi account status ──────────────────────────────

router.get("/residents/:id/site-access", async (req, res): Promise<void> => {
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

  const sites = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.isActive, true));
  const accounts = await db.select().from(residentUnifiAccountsTable)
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

// ─── Sync: push resident to every active site ─────────────────────────────────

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

  // Load all active sites
  const sites = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.isActive, true));
  if (sites.length === 0) {
    const syncedAt = new Date();
    await db.update(residentsTable)
      .set({ syncStatus: "error", syncError: "No active UniFi sites configured", syncedAt })
      .where(eq(residentsTable.id, params.data.id));
    res.json({ success: false, residentId: params.data.id, unifiUserId: null, message: "No active UniFi sites configured", syncedAt });
    return;
  }

  // Pre-load vehicles, creds, policies once (shared across all sites)
  const vehicles = await db.select().from(vehiclesTable).where(eq(vehiclesTable.residentId, params.data.id));
  const creds = await db.select().from(credentialsTable).where(eq(credentialsTable.residentId, params.data.id));
  const policyRows = await db
    .select({ policy: accessPoliciesTable })
    .from(residentAccessPoliciesTable)
    .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
    .where(eq(residentAccessPoliciesTable.residentId, params.data.id));

  await db.update(residentsTable).set({ syncStatus: "pending" }).where(eq(residentsTable.id, params.data.id));

  const allWarnings: string[] = [];
  let primaryUnifiUserId: string | null = null;
  let atLeastOneSuccess = false;
  let allFailed = true;

  for (const site of sites) {
    const token = process.env[site.tokenEnvKey];
    if (!token) {
      req.log.warn({ site: site.slug }, "Site token not configured, skipping");
      // Mark this site as error in resident_unifi_accounts
      const existing = await db.select().from(residentUnifiAccountsTable)
        .where(and(eq(residentUnifiAccountsTable.residentId, params.data.id), eq(residentUnifiAccountsTable.siteId, site.id)));
      const errorMsg = `API token not configured (env: ${site.tokenEnvKey})`;
      if (existing.length > 0) {
        await db.update(residentUnifiAccountsTable)
          .set({ syncStatus: "error", syncError: errorMsg })
          .where(and(eq(residentUnifiAccountsTable.residentId, params.data.id), eq(residentUnifiAccountsTable.siteId, site.id)));
      } else {
        await db.insert(residentUnifiAccountsTable).values({
          residentId: params.data.id, siteId: site.id, syncStatus: "error", syncError: errorMsg,
        });
      }
      allWarnings.push(`${site.name}: token not configured`);
      continue;
    }

    const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);

    try {
      // Get existing account for this site (to know whether to create or update)
      const [existing] = await db.select().from(residentUnifiAccountsTable)
        .where(and(eq(residentUnifiAccountsTable.residentId, params.data.id), eq(residentUnifiAccountsTable.siteId, site.id)));

      // Fall back to the resident-level unifi_user_id for the palmetto site on first migration
      const existingUnifiId = existing?.unifiUserId
        ?? (site.slug === "palmetto" ? resident.unifiUserId : null);

      const unifiUserId = await client.syncResident({
        unifiUserId: existingUnifiId ?? null,
        firstName: resident.firstName,
        lastName: resident.lastName,
        email: resident.email,
        phone: resident.phone ?? "",
        role: resident.role,
      });

      // Save/update the per-site account immediately
      const syncedAt = new Date();
      if (existing) {
        await db.update(residentUnifiAccountsTable)
          .set({ unifiUserId, syncStatus: "synced", syncError: null, syncedAt })
          .where(and(eq(residentUnifiAccountsTable.residentId, params.data.id), eq(residentUnifiAccountsTable.siteId, site.id)));
      } else {
        await db.insert(residentUnifiAccountsTable).values({
          residentId: params.data.id, siteId: site.id, unifiUserId, syncStatus: "synced", syncedAt,
        });
      }

      // Keep primary unifi_user_id on resident row (first successful site, prefer palmetto)
      if (!primaryUnifiUserId || site.slug === "palmetto") {
        primaryUnifiUserId = unifiUserId;
      }
      atLeastOneSuccess = true;
      allFailed = false;

      // Sync license plates (non-fatal)
      if (vehicles.length > 0) {
        try {
          await client.assignLicensePlates(unifiUserId, vehicles.map((v) => v.licensePlate));
        } catch (err) {
          allWarnings.push(`${site.name} license plates: ${err instanceof Error ? err.message : String(err)}`);
          req.log.warn({ site: site.slug, unifiUserId, err }, "License plate sync failed (non-fatal)");
        }
      }

      // Sync PINs (non-fatal)
      for (const cred of creds) {
        if (cred.type === "pin" && cred.pinValue) {
          try {
            await client.assignPinToUser(unifiUserId, cred.pinValue);
          } catch (err) {
            allWarnings.push(`${site.name} PIN: ${err instanceof Error ? err.message : String(err)}`);
            req.log.warn({ site: site.slug, unifiUserId, err }, "PIN sync failed (non-fatal)");
          }
        }
      }

      // Sync access policies (non-fatal)
      for (const { policy } of policyRows) {
        if (policy.unifiPolicyId) {
          try {
            await client.assignPolicyToUser(unifiUserId, policy.unifiPolicyId);
          } catch (err) {
            allWarnings.push(`${site.name} policy ${policy.name}: ${err instanceof Error ? err.message : String(err)}`);
            req.log.warn({ site: site.slug, unifiUserId, err }, "Policy sync failed (non-fatal)");
          }
        }
      }

      req.log.info({ site: site.slug, unifiUserId }, "Site sync complete");
    } catch (err) {
      const siteErr = err instanceof Error ? err.message : String(err);

      // Detect bridge-level "Unknown site" — means this site's bridge isn't running yet.
      // Treat as a soft warning so overall sync still succeeds on connected sites.
      const isBridgeNotConnected = siteErr.includes("Unknown site:") || siteErr.includes("token not configured");

      if (isBridgeNotConnected) {
        req.log.warn({ site: site.slug }, "Site bridge not connected (soft warning)");
        const notConnectedMsg = `Bridge not running for this site (${site.name})`;
        allWarnings.push(`${site.name}: bridge not connected`);
        const [existing] = await db.select().from(residentUnifiAccountsTable)
          .where(and(eq(residentUnifiAccountsTable.residentId, params.data.id), eq(residentUnifiAccountsTable.siteId, site.id)));
        if (existing) {
          await db.update(residentUnifiAccountsTable)
            .set({ syncStatus: "not_synced", syncError: notConnectedMsg })
            .where(and(eq(residentUnifiAccountsTable.residentId, params.data.id), eq(residentUnifiAccountsTable.siteId, site.id)));
        } else {
          await db.insert(residentUnifiAccountsTable).values({
            residentId: params.data.id, siteId: site.id, syncStatus: "not_synced", syncError: notConnectedMsg,
          });
        }
        // Don't set allFailed for bridge-not-connected — let other sites carry the sync
      } else {
        allWarnings.push(`${site.name}: ${siteErr}`);
        req.log.error({ site: site.slug, err }, "Site sync failed");
        const [existing] = await db.select().from(residentUnifiAccountsTable)
          .where(and(eq(residentUnifiAccountsTable.residentId, params.data.id), eq(residentUnifiAccountsTable.siteId, site.id)));
        if (existing) {
          await db.update(residentUnifiAccountsTable)
            .set({ syncStatus: "error", syncError: siteErr })
            .where(and(eq(residentUnifiAccountsTable.residentId, params.data.id), eq(residentUnifiAccountsTable.siteId, site.id)));
        } else {
          await db.insert(residentUnifiAccountsTable).values({
            residentId: params.data.id, siteId: site.id, syncStatus: "error", syncError: siteErr,
          });
        }
        allFailed = allFailed && true;
      }
    }
  }

  const syncedAt = new Date();
  const overallStatus = allFailed ? "error" : "synced";
  const overallError = allWarnings.length > 0 ? allWarnings.join("; ") : null;

  await db.update(residentsTable)
    .set({
      syncStatus: overallStatus,
      unifiUserId: primaryUnifiUserId ?? resident.unifiUserId,
      syncError: overallError,
      syncedAt,
    })
    .where(eq(residentsTable.id, params.data.id));

  await logActivity(
    "resident", params.data.id,
    `${resident.firstName} ${resident.lastName}`,
    atLeastOneSuccess ? "synced" : "sync_failed",
    atLeastOneSuccess ? "success" : "error",
    overallError ?? undefined,
  );

  res.json({
    success: atLeastOneSuccess,
    residentId: params.data.id,
    unifiUserId: primaryUnifiUserId,
    message: allWarnings.length > 0
      ? `Synced to ${sites.length} site(s) (warnings: ${allWarnings.join("; ")})`
      : `Resident synced to ${sites.length} UniFi site(s)`,
    syncedAt,
  });
});

export default router;
