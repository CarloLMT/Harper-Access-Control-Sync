import { Router, type IRouter } from "express";
import { isBuiltinAdmin } from "../lib/admin-access";
import { eq, or, and, inArray, sql, isNull, isNotNull, ne, getTableColumns } from "drizzle-orm";
import PDFDocument from "pdfkit";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { normalizeResidentFields } from "../lib/format";
import { LIST_SYNC_ERROR_LIMIT, listSiteAccounts } from "../lib/resident-list-summary";
import { residentSearchCondition } from "../lib/resident-search";
import { pendingRegistrationCondition } from "../lib/pending-registration";
import {
  db,
  residentsTable,
  vehiclesTable,
  credentialsTable,
  residentAccessPoliciesTable,
  accessPoliciesTable,
  unifiSitesTable,
  residentUnifiAccountsTable,
  activityLogsTable,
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
  DryRunResidentSyncParams,
  BulkDeleteResidentsBody,
  ExportResidentDataBody,
  ArchiveResidentParams,
  UnarchiveResidentParams,
} from "@workspace/api-zod";
import { csvCell, residentExportFilename, storedSiteAction } from "../lib/resident-export";
import { syncResidentFull } from "../lib/sync-engine";
import { previewResidentSync } from "../lib/sync-dry-run";
import { logActivity } from "../lib/activity";
import {
  assertResidentIdentityAvailable,
  ResidentIdentityConflictError,
} from "../lib/resident-identity";
import {
  assertVehiclePlateAvailable,
  normalizeVehiclePlate,
  VehiclePlateConflictError,
  vehiclePlateConflictResponse,
} from "../lib/vehicle-plate-normalization";

const router: IRouter = Router();
const gzipAsync = promisify(gzip);

router.get("/residents", async (req, res): Promise<void> => {
  const parsed = ListResidentsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { search, role, syncStatus, hasFilter, archived, selfRegistered, residentType, residentGroup, policyIds, syncedSite, linkedSite, syncBatch } = parsed.data;

  const syncedSiteCount = sql<number>`(
    select count(*)::int from resident_unifi_accounts
    where resident_unifi_accounts.resident_id = ${residentsTable.id}
      and resident_unifi_accounts.sync_status = 'synced'
      and exists (select 1 from unifi_sites where unifi_sites.id = resident_unifi_accounts.site_id and unifi_sites.is_active = true)
  )`.as("synced_site_count");

  const syncedSiteNames = sql<string[]>`(
    select coalesce(array_agg(us.name), array[]::text[])
    from resident_unifi_accounts rua
    inner join unifi_sites us on us.id = rua.site_id
    where rua.resident_id = residents.id
      and rua.sync_status = 'synced'
      and us.is_active = true
  )`.as("synced_site_names");

  const erroredSiteNames = sql<string[]>`(
    select coalesce(array_agg(us.name), array[]::text[])
    from resident_unifi_accounts rua
    inner join unifi_sites us on us.id = rua.site_id
    where rua.resident_id = residents.id
      and rua.sync_status = 'error'
      and us.is_active = true
  )`.as("errored_site_names");

  const syncBatchId = sql<string | null>`(
    select sbm.batch_id from sync_batch_members sbm
    where sbm.resident_id = ${residentsTable.id}
    limit 1
  )`.as("sync_batch_id");

  let query = db
    .select({
      ...getTableColumns(residentsTable),
      isPendingRegistration: pendingRegistrationCondition().as("is_pending_registration"),
      syncError: sql<string | null>`left(${residentsTable.syncError}, ${LIST_SYNC_ERROR_LIMIT + 1})`,
      syncedSiteCount, syncedSiteNames, erroredSiteNames, syncBatchId,
    })
    .from(residentsTable)
    .$dynamic();

  const conditions = [];

  // By default only return active (non-archived) residents; pass archived="true" for the archived list
  if (archived === "true") {
    conditions.push(isNotNull(residentsTable.archivedAt));
  } else {
    conditions.push(isNull(residentsTable.archivedAt));
    // Staff rule (2026-12-12): people still waiting in Pending Registrations or
    // Tenant Registrations are not shown in the resident list. They appear
    // there once their registration is synced or their lease is approved.
    if (residentGroup !== "pending_registrations") {
      conditions.push(sql`not ${pendingRegistrationCondition()}`);
      conditions.push(or(
        isNull(residentsTable.residentType),
        ne(residentsTable.residentType, "tenant"),
        isNotNull(residentsTable.leaseExpiresAt),
      ));
    }
  }
  const searchCondition = residentSearchCondition(search);
  if (searchCondition) conditions.push(searchCondition);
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
  if (residentType === "tenant") {
    conditions.push(eq(residentsTable.residentType, "tenant"));
  } else if (residentType === "non_tenant") {
    conditions.push(or(isNull(residentsTable.residentType), ne(residentsTable.residentType, "tenant")));
  }
  if (residentGroup === "sync_eligible") {
    conditions.push(
      and(
        or(
          isNull(residentsTable.residentType),
          ne(residentsTable.residentType, "tenant"),
          isNotNull(residentsTable.leaseExpiresAt),
        ),
      ),
    );
  } else if (residentGroup === "unverified_tenants") {
    conditions.push(
      and(
        eq(residentsTable.residentType, "tenant"),
        isNull(residentsTable.leaseExpiresAt),
      ),
    );
  } else if (residentGroup === "new_registrations") {
    conditions.push(eq(residentsTable.selfRegistered, true));
  } else if (residentGroup === "pending_registrations") {
    conditions.push(pendingRegistrationCondition());
  }
  if (policyIds) {
    const ids = policyIds.split(",").map((s) => parseInt(s.trim(), 10)).filter((n) => Number.isFinite(n));
    if (ids.length > 0) {
      const idsCsv = ids.join(",");
      conditions.push(
        sql`exists (
          select 1 from resident_access_policies rap
          where rap.resident_id = ${residentsTable.id}
            and rap.policy_id = any(string_to_array(${idsCsv}, ',')::integer[])
        )`,
      );
    }
  }
  if (syncedSite) {
    const slugs = syncedSite.split(",").map((s) => s.trim()).filter(Boolean);
    if (slugs.length > 0) {
      // Must be synced at least one of the selected sites
      const siteConditions = slugs.map((slug) =>
        sql`exists (
          select 1 from resident_unifi_accounts rua
          inner join unifi_sites us on us.id = rua.site_id
          where rua.resident_id = residents.id
            and rua.sync_status = 'synced'
            and us.slug = ${slug}
        )`,
      );
      conditions.push(or(...siteConditions)!);
      // Must NOT be synced at any site outside the selected set
      const slugsCsv = slugs.join(",");
      conditions.push(
        sql`not exists (
          select 1 from resident_unifi_accounts rua_excl
          inner join unifi_sites us_excl on us_excl.id = rua_excl.site_id
          where rua_excl.resident_id = residents.id
            and rua_excl.sync_status = 'synced'
            and us_excl.slug != all(string_to_array(${slugsCsv}, ','))
        )`,
      );
    }
  }
  if (linkedSite?.trim()) {
    conditions.push(sql`exists (
      select 1 from resident_unifi_accounts rua_linked
      inner join unifi_sites us_linked on us_linked.id = rua_linked.site_id
      where rua_linked.resident_id = ${residentsTable.id}
        and us_linked.slug = ${linkedSite.trim()}
        and us_linked.is_active = true
        and nullif(btrim(rua_linked.unifi_user_id), '') is not null
    )`);
  }
  if (syncBatch === "unassigned") {
    conditions.push(sql`not exists (
      select 1 from sync_batch_members sbm
      where sbm.resident_id = ${residentsTable.id}
    )`);
  } else if (syncBatch) {
    conditions.push(sql`exists (
      select 1 from sync_batch_members sbm
      where sbm.resident_id = ${residentsTable.id}
        and sbm.batch_id = ${syncBatch}
    )`);
  }

  if (conditions.length > 0) {
    query = query.where(and(...conditions));
  }

  const residents = await query.orderBy(residentsTable.lastName);
  const activeSites = await db
    .select({ id: unifiSitesTable.id, slug: unifiSitesTable.slug, name: unifiSitesTable.name })
    .from(unifiSitesTable)
    .where(and(
      eq(unifiSitesTable.isActive, true),
      linkedSite?.trim() ? eq(unifiSitesTable.slug, linkedSite.trim()) : undefined,
    ))
    .orderBy(unifiSitesTable.name, unifiSitesTable.id);
  const residentIds = residents.map((resident) => resident.id);
  const siteAccountRows = residentIds.length && activeSites.length
    ? await db.select({
        residentId: residentUnifiAccountsTable.residentId,
        siteId: residentUnifiAccountsTable.siteId,
        unifiUserId: residentUnifiAccountsTable.unifiUserId,
        syncStatus: residentUnifiAccountsTable.syncStatus,
        syncError: sql<string | null>`left(${residentUnifiAccountsTable.syncError}, ${LIST_SYNC_ERROR_LIMIT + 1})`,
        syncedAt: residentUnifiAccountsTable.syncedAt,
      }).from(residentUnifiAccountsTable)
        .where(and(
          inArray(residentUnifiAccountsTable.residentId, residentIds),
          inArray(residentUnifiAccountsTable.siteId, activeSites.map((site) => site.id)),
        ))
    : [];
  const body = JSON.stringify(listSiteAccounts(residents, activeSites, siteAccountRows));
  res.vary("Accept-Encoding");
  const acceptsGzip = (req.headers["accept-encoding"] ?? "")
    .split(",")
    .some((encoding) => {
      const [name, ...options] = encoding.trim().split(";");
      const quality = options.find((option) => option.trim().startsWith("q="));
      return name === "gzip" && (!quality || Number(quality.trim().slice(2)) > 0);
    });
  if (body.length > 128_000 && acceptsGzip) {
    const compressed = await gzipAsync(body);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Encoding", "gzip");
    res.send(compressed);
  } else {
    res.type("json").send(body);
  }
});

router.post("/residents", async (req, res): Promise<void> => {
  const parsed = CreateResidentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const normalized = normalizeResidentFields(parsed.data);
  const rawExceptionReason =
    typeof req.body?.householdExceptionReason === "string"
      ? req.body.householdExceptionReason.trim()
      : "";

  try {
    const resident = await db.transaction(async (tx) => {
      const identityCheck = await assertResidentIdentityAvailable(tx, [{
        firstName: normalized.firstName,
        lastName: normalized.lastName,
        address: normalized.address,
        email: normalized.email,
        phone: normalized.phone,
        role: normalized.role,
      }], { exceptionReason: rawExceptionReason });

      const [created] = await tx.insert(residentsTable).values({
        email: "",
        phone: "",
        ...normalized,
        address: (normalized.address as string | undefined) ?? "",
        unitNumber: (normalized.address as string | undefined) ?? "",
      }).returning();

      if (identityCheck.exceptionUsed && rawExceptionReason) {
        await tx.insert(activityLogsTable).values({
          entityType: "resident",
          entityId: created.id,
          entityName: `${created.firstName} ${created.lastName}`,
          action: "updated",
          status: "info",
          message: `Household capacity exception approved: ${rawExceptionReason}`,
          performedBy: req.authUser?.displayName ?? req.authUser?.username ?? "staff",
        });
      }

      return created;
    });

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
  } catch (err) {
    if (err instanceof ResidentIdentityConflictError) {
      res.status(409).json({ code: err.code, error: err.message });
      return;
    }
    throw err;
  }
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

// GET /residents/export — full CSV download (all residents + credentials + vehicles + policies)
// Must be declared BEFORE /:id to prevent Express matching "export" as an ID.
router.route("/residents/export").get(exportResidents).post(exportResidents);
async function exportResidents(req: import("express").Request, res: import("express").Response): Promise<void> {
  let selectedIds: number[] | undefined;
  let siteSlug: string | undefined;
  if (req.method === "POST") {
    const parsed = ExportResidentDataBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    selectedIds = parsed.data.residentIds;
    siteSlug = parsed.data.siteSlug?.trim();
    if (
      (!selectedIds?.length && !siteSlug)
      || (selectedIds && (
        selectedIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
        || new Set(selectedIds).size !== selectedIds.length
      ))
    ) {
      res.status(400).json({
        error: "Provide a nonempty active site slug and/or a list of unique positive resident IDs (maximum 50000).",
      });
      return;
    }
  }
  res.setHeader("Cache-Control", "no-store");

  // 1. All residents (no pagination)
  const exportConditions = [];
  if (selectedIds) exportConditions.push(inArray(residentsTable.id, selectedIds));
  if (siteSlug) {
    exportConditions.push(sql`exists (
      select 1 from resident_unifi_accounts rua_export
      inner join unifi_sites us_export on us_export.id = rua_export.site_id
      where rua_export.resident_id = ${residentsTable.id}
        and us_export.slug = ${siteSlug}
        and us_export.is_active = true
        and nullif(btrim(rua_export.unifi_user_id), '') is not null
    )`);
  }
  const residents = await db
    .select()
    .from(residentsTable)
    .where(exportConditions.length ? and(...exportConditions) : undefined)
    .orderBy(residentsTable.lastName, residentsTable.firstName);

  if (selectedIds && !siteSlug && residents.length !== selectedIds.length) {
    res.status(409).json({ error: "Some residents no longer exist. Refresh the list before exporting." });
    return;
  }
  if (residents.length === 0) {
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${residentExportFilename(siteSlug)}"`);
    res.send("\uFEFF" + csvCell("selected_site") + "\r\n");
    return;
  }

  const ids = residents.map((r) => r.id);

  // 2. Credentials, vehicles, policies — one query each, keyed by residentId
  const [creds, vehicles, rapRows, sites, siteAccounts] = await Promise.all([
    db.select().from(credentialsTable).where(inArray(credentialsTable.residentId, ids)),
    db.select().from(vehiclesTable).where(inArray(vehiclesTable.residentId, ids)),
    db
      .select({ residentId: residentAccessPoliciesTable.residentId, policyName: accessPoliciesTable.name })
      .from(residentAccessPoliciesTable)
      .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
      .where(inArray(residentAccessPoliciesTable.residentId, ids)),
    db.select().from(unifiSitesTable)
      .where(eq(unifiSitesTable.isActive, true))
      .orderBy(unifiSitesTable.name, unifiSitesTable.id),
    db.select().from(residentUnifiAccountsTable)
      .where(inArray(residentUnifiAccountsTable.residentId, ids)),
  ]);

  const accountsByResident = new Map<number, Map<number, typeof siteAccounts[number]>>();
  for (const account of siteAccounts) {
    if (!accountsByResident.has(account.residentId)) accountsByResident.set(account.residentId, new Map());
    accountsByResident.get(account.residentId)!.set(account.siteId, account);
  }

  const credsByResident = new Map<number, typeof creds>();
  for (const c of creds) {
    if (!credsByResident.has(c.residentId)) credsByResident.set(c.residentId, []);
    credsByResident.get(c.residentId)!.push(c);
  }
  const vehiclesByResident = new Map<number, typeof vehicles>();
  for (const v of vehicles) {
    if (!vehiclesByResident.has(v.residentId)) vehiclesByResident.set(v.residentId, []);
    vehiclesByResident.get(v.residentId)!.push(v);
  }
  const policiesByResident = new Map<number, string[]>();
  for (const r of rapRows) {
    if (!policiesByResident.has(r.residentId)) policiesByResident.set(r.residentId, []);
    policiesByResident.get(r.residentId)!.push(r.policyName);
  }

  // 3. Build CSV
  const header = [
    "selected_site",
    "id", "first_name", "last_name", "unit_number", "address",
    "email", "phone", "role", "resident_type", "notes",
    "sec_first_name", "sec_last_name", "sec_email", "sec_phone", "sec_address",
    "sync_status", "synced_at", "lease_expires_at", "source", "self_registered", "created_at",
    "pins (may contain imported hashes; not guaranteed usable)", "nfc_tokens", "mobile_app",
    "vehicles",
    "access_policies",
    "license_plates", "ez_tags", "toll_tag_numbers", "vehicle_nfc_cards",
    "unifi_linked_sites",
    ...sites.flatMap(site => [
      `unifi_user_id: ${site.name}`,
      `stored_sync_status: ${site.name}`,
      `stored_sync_error: ${site.name}`,
      `stored_last_synced: ${site.name}`,
      `action_hint: ${site.name}`,
    ]),
  ].map(csvCell).join(",");

  const rows = residents.map((r) => {
    const resCreds = credsByResident.get(r.id) ?? [];
    const pins     = resCreds.filter((c) => c.type === "pin").map((c) => c.pinValue ?? "").join("; ");
    const nfcTokens = resCreds.filter((c) => c.type === "nfc").map((c) => c.nfcToken ?? c.label ?? "").join("; ");
    const mobile   = resCreds.filter((c) => c.type === "mobile_app").map((c) => c.label ?? "mobile").join("; ");

    const resVehicles = (vehiclesByResident.get(r.id) ?? []).map((v) => {
      const parts = [v.licensePlate, v.state, v.make, v.model, v.color, v.year].filter(Boolean);
      return parts.join(" ");
    }).join("; ");

    const policies = (policiesByResident.get(r.id) ?? []).join("; ");

    return [
      csvCell(siteSlug ?? "all-sites"),
      r.id,
      csvCell(r.firstName),
      csvCell(r.lastName),
      csvCell(r.unitNumber),
      csvCell(r.address),
      csvCell(r.email),
      csvCell(r.phone),
      r.role,
      csvCell(r.residentType),
      csvCell(r.notes),
      csvCell(r.secFirstName),
      csvCell(r.secLastName),
      csvCell(r.secEmail),
      csvCell(r.secPhone),
      csvCell(r.secAddress),
      r.syncStatus,
      r.syncedAt?.toISOString() ?? "",
      r.leaseExpiresAt?.toISOString() ?? "",
      r.source,
      r.selfRegistered ? "yes" : "no",
      r.createdAt.toISOString(),
      csvCell(pins),
      csvCell(nfcTokens),
      csvCell(mobile),
      csvCell(resVehicles),
      csvCell(policies),
      csvCell((vehiclesByResident.get(r.id) ?? []).map(v => v.licensePlate).join("; ")),
      csvCell((vehiclesByResident.get(r.id) ?? []).map(v => v.rfidTag).filter(Boolean).join("; ")),
      csvCell((vehiclesByResident.get(r.id) ?? []).map(v => v.tollTagNumber).filter(Boolean).join("; ")),
      csvCell((vehiclesByResident.get(r.id) ?? []).map(v => v.nfcCard).filter(Boolean).join("; ")),
      csvCell(sites.filter(site => accountsByResident.get(r.id)?.get(site.id)?.unifiUserId)
        .map(site => site.name).join("; ")),
      ...sites.flatMap(site => {
        const account = accountsByResident.get(r.id)?.get(site.id);
        return [
          csvCell(account?.unifiUserId),
          csvCell(account?.syncStatus ?? "not_synced"),
          csvCell(account?.syncError),
          csvCell(account?.syncedAt),
          csvCell(storedSiteAction(account)),
        ];
      }),
    ].join(",");
  });

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${residentExportFilename(siteSlug)}"`);
  res.send("\uFEFF" + header + "\r\n" + rows.join("\r\n"));
}

router.get("/residents/:id", async (req, res): Promise<void> => {
  const params = GetResidentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [resident] = await db
    .select({
      ...getTableColumns(residentsTable),
      isPendingRegistration: pendingRegistrationCondition().as("is_pending_registration"),
    })
    .from(residentsTable)
    .where(eq(residentsTable.id, params.data.id));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const [vehicles, credentials, policyRows, siteRows] = await Promise.all([
    db.select().from(vehiclesTable).where(eq(vehiclesTable.residentId, params.data.id)),
    db.select().from(credentialsTable).where(eq(credentialsTable.residentId, params.data.id)),
    db
      .select({ rap: residentAccessPoliciesTable, policy: accessPoliciesTable })
      .from(residentAccessPoliciesTable)
      .innerJoin(
        accessPoliciesTable,
        eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id),
      )
      .where(eq(residentAccessPoliciesTable.residentId, params.data.id)),
    db
      .select({
        siteId: unifiSitesTable.id,
        siteSlug: unifiSitesTable.slug,
        siteName: unifiSitesTable.name,
        unifiUserId: residentUnifiAccountsTable.unifiUserId,
        syncStatus: residentUnifiAccountsTable.syncStatus,
        syncError: residentUnifiAccountsTable.syncError,
        syncedAt: residentUnifiAccountsTable.syncedAt,
      })
      .from(unifiSitesTable)
      .leftJoin(
        residentUnifiAccountsTable,
        and(
          eq(residentUnifiAccountsTable.siteId, unifiSitesTable.id),
          eq(residentUnifiAccountsTable.residentId, params.data.id),
        ),
      )
      .where(eq(unifiSitesTable.isActive, true))
      .orderBy(unifiSitesTable.name, unifiSitesTable.id),
  ]);

  const accessPolicies = policyRows.map((row) => ({
    id: row.rap.id,
    residentId: row.rap.residentId,
    policyId: row.rap.policyId,
    policy: row.policy,
    assignedAt: row.rap.assignedAt,
  }));

  const siteAccounts = siteRows.map((site) => ({
    ...site,
    syncStatus: site.syncStatus ?? "not_synced",
    syncError: site.syncError ?? null,
    syncedAt: site.syncedAt ?? null,
  }));

  res.json({ ...resident, vehicles, credentials, accessPolicies, siteAccounts });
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

  const normalized = normalizeResidentFields(parsed.data);
  const rawExceptionReason =
    typeof req.body?.householdExceptionReason === "string"
      ? req.body.householdExceptionReason.trim()
      : "";

  let resident;
  try {
    resident = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(residentsTable)
        .where(eq(residentsTable.id, params.data.id));
      if (!current) return undefined;

      const nextRole = normalized.role ?? current.role;
      const nextAddress = normalized.address ?? current.address;
      const identityCheck = await assertResidentIdentityAvailable(tx, [{
        firstName: normalized.firstName ?? current.firstName,
        lastName: normalized.lastName ?? current.lastName,
        address: nextAddress,
        email: normalized.email ?? current.email,
        phone: normalized.phone ?? current.phone,
        role: nextRole,
        residentId: current.id,
      }], {
        excludeResidentId: current.id,
        exceptionReason: rawExceptionReason,
      });

      const [updated] = await tx
        .update(residentsTable)
        .set({
          ...normalized,
          unitNumber: (normalized.address as string | undefined) ?? current.unitNumber ?? "",
          syncStatus: "pending",
        })
        .where(eq(residentsTable.id, params.data.id))
        .returning();

      if (updated && identityCheck.exceptionUsed && rawExceptionReason) {
        await tx.insert(activityLogsTable).values({
          entityType: "resident",
          entityId: updated.id,
          entityName: `${updated.firstName} ${updated.lastName}`,
          action: "updated",
          status: "info",
          message: `Household capacity exception approved: ${rawExceptionReason}`,
          performedBy: req.authUser?.displayName ?? req.authUser?.username ?? "staff",
        });
      }

      return updated;
    });
  } catch (err) {
    if (err instanceof ResidentIdentityConflictError) {
      res.status(409).json({ code: err.code, error: err.message });
      return;
    }
    throw err;
  }

  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  // Tenants are never synced to UniFi — correct syncStatus back to not_synced
  if (resident.residentType === "tenant") {
    [resident] = await db
      .update(residentsTable)
      .set({ syncStatus: "not_synced" })
      .where(eq(residentsTable.id, resident.id))
      .returning();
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

  const exceptionReason =
    typeof req.body?.householdExceptionReason === "string"
      ? req.body.householdExceptionReason.trim()
      : "";

  let restoreResult;
  try {
    restoreResult = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(residentsTable)
        .where(eq(residentsTable.id, params.data.id))
        .for("update");
      if (!current) return undefined;

      const identityCheck = await assertResidentIdentityAvailable(tx, [{
        firstName: current.firstName,
        lastName: current.lastName,
        address: current.unitNumber || current.address,
        email: current.email,
        phone: current.phone,
        role: current.role,
        residentId: current.id,
      }], {
        excludeResidentId: current.id,
        exceptionReason,
      });

      // Keep the resident archived while acquiring every plate lock and
      // checking active owners. Sorting prevents deadlocks when two restores
      // contain overlapping plate sets.
      const residentVehicles = await tx
        .select({ licensePlate: vehiclesTable.licensePlate })
        .from(vehiclesTable)
        .where(eq(vehiclesTable.residentId, current.id));
      const normalizedPlates = [...new Set(
        residentVehicles
          .map((vehicle) => normalizeVehiclePlate(vehicle.licensePlate).licensePlate)
          .filter(Boolean),
      )].sort();
      for (const normalizedPlate of normalizedPlates) {
        await assertVehiclePlateAvailable(tx, normalizedPlate);
      }

      const [restored] = await tx
        .update(residentsTable)
        .set({ archivedAt: null, syncStatus: "not_synced", syncError: null })
        .where(eq(residentsTable.id, params.data.id))
        .returning();
      return { resident: restored, exceptionUsed: identityCheck.exceptionUsed };
    });
  } catch (error) {
    if (error instanceof ResidentIdentityConflictError) {
      res.status(409).json({ code: error.code, error: error.message });
      return;
    }
    if (error instanceof VehiclePlateConflictError) {
      res.status(409).json(vehiclePlateConflictResponse(error));
      return;
    }
    throw error;
  }

  if (!restoreResult) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }
  const { resident, exceptionUsed } = restoreResult;

  await logActivity(
    "resident",
    resident.id,
    `${resident.firstName} ${resident.lastName}`,
    "unarchived",
    "success",
    "Resident restored to active status",
    req.authUser?.displayName,
  );
  if (exceptionUsed && exceptionReason) {
    await logActivity(
      "resident",
      resident.id,
      `${resident.firstName} ${resident.lastName}`,
      "updated",
      "info",
      `Household identity exception used while restoring resident: ${exceptionReason}`,
      req.authUser?.displayName,
    );
  }
  res.json(resident);
});

// ─── PDF export ───────────────────────────────────────────────────────────────

router.get("/residents/:id/pdf", async (req, res): Promise<void> => {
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

  const [vehicles, credentials, policyRows] = await Promise.all([
    db.select().from(vehiclesTable).where(eq(vehiclesTable.residentId, params.data.id)),
    db.select().from(credentialsTable).where(eq(credentialsTable.residentId, params.data.id)),
    db
      .select({ rap: residentAccessPoliciesTable, policy: accessPoliciesTable })
      .from(residentAccessPoliciesTable)
      .innerJoin(accessPoliciesTable, eq(residentAccessPoliciesTable.policyId, accessPoliciesTable.id))
      .where(eq(residentAccessPoliciesTable.residentId, params.data.id)),
  ]);

  const fullName = `${resident.firstName} ${resident.lastName}`;
  const safeFilename = fullName.replace(/[^a-z0-9]/gi, "_").toLowerCase();

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="resident_${safeFilename}.pdf"`);

  const doc = new PDFDocument({ margin: 50, size: "LETTER" });
  doc.pipe(res);

  const BLUE = "#2563EB";
  const GRAY = "#6B7280";
  const LIGHT = "#F3F4F6";
  const BLACK = "#111827";
  const pageWidth = doc.page.width - 100;

  // ── Header ────────────────────────────────────────────────────────────────
  doc.rect(0, 0, doc.page.width, 90).fill(BLUE);
  doc.fill("#FFFFFF").font("Helvetica-Bold").fontSize(22).text("Harpers Preserve HOA", 50, 20);
  doc.font("Helvetica").fontSize(11).text("Resident Access Profile", 50, 48);
  doc.fontSize(9).text(`Generated: ${new Date().toLocaleString()}`, 50, 66);
  doc.fill(BLACK).moveDown();

  // ── Name + status banner ──────────────────────────────────────────────────
  doc.y = 105;
  doc.font("Helvetica-Bold").fontSize(18).fill(BLACK).text(fullName, 50);
  doc.font("Helvetica").fontSize(10).fill(GRAY)
    .text(`${resident.address || "—"}  ·  ${resident.role.charAt(0).toUpperCase() + resident.role.slice(1)}  ·  Sync: ${resident.syncStatus.replace("_", " ")}`, 50);

  doc.moveDown(0.5);
  doc.moveTo(50, doc.y).lineTo(50 + pageWidth, doc.y).strokeColor("#E5E7EB").lineWidth(1).stroke();
  doc.moveDown(0.5);

  // ── Section helper ────────────────────────────────────────────────────────
  const section = (title: string) => {
    doc.moveDown(0.8);
    doc.rect(50, doc.y, pageWidth, 20).fill(LIGHT);
    doc.fill(BLUE).font("Helvetica-Bold").fontSize(10).text(title, 54, doc.y - 16);
    doc.fill(BLACK).font("Helvetica").fontSize(10);
    doc.moveDown(0.4);
  };

  const row = (label: string, value: string | null | undefined) => {
    if (!value) return;
    const startY = doc.y;
    doc.font("Helvetica-Bold").fontSize(9).fill(GRAY).text(label, 54, startY, { width: 130, continued: false });
    doc.font("Helvetica").fontSize(9).fill(BLACK).text(value, 200, startY, { width: pageWidth - 150 });
    doc.moveDown(0.3);
  };

  // ── Personal Details ──────────────────────────────────────────────────────
  section("PERSONAL DETAILS");
  row("Email", resident.email || null);
  row("Phone", resident.phone || null);
  row("Address", resident.address || null);
  row("Address", resident.address || null);
  row("Added On", new Date(resident.createdAt).toLocaleDateString());
  if (resident.syncedAt) row("Last Synced", new Date(resident.syncedAt).toLocaleString());
  if (resident.notes) row("Notes", resident.notes);

  // ── Secondary Contact ─────────────────────────────────────────────────────
  if (resident.secFirstName || resident.secLastName || resident.secEmail) {
    section("SECONDARY CONTACT");
    const secName = [resident.secFirstName, resident.secLastName].filter(Boolean).join(" ");
    if (secName) row("Name", secName);
    if (resident.secEmail) row("Email", resident.secEmail);
    if (resident.secPhone) row("Phone", resident.secPhone);
    if (resident.secAddress) row("Address", resident.secAddress);
  }

  // ── Vehicles ──────────────────────────────────────────────────────────────
  section(`VEHICLES (${vehicles.length})`);
  if (vehicles.length === 0) {
    doc.font("Helvetica").fontSize(9).fill(GRAY).text("No vehicles registered.", 54);
    doc.moveDown(0.3);
  } else {
    vehicles.forEach((v, i) => {
      doc.font("Helvetica-Bold").fontSize(9).fill(BLACK)
        .text(`${i + 1}. ${v.licensePlate}${v.state ? ` (${v.state})` : ""}`, 54);
      const details = [
        v.make && v.model ? `${v.make} ${v.model}` : (v.make || v.model || null),
        v.color,
        v.rfidTag ? `EZ-Tag: ${v.rfidTag}` : null,
        v.tollTagNumber ? `Toll Tag: ${v.tollTagNumber}` : null,
        v.nfcCard ? `NFC Card: ${v.nfcCard}` : null,
      ].filter(Boolean).join("  ·  ");
      if (details) {
        doc.font("Helvetica").fontSize(9).fill(GRAY).text(details, 66);
      }
      doc.moveDown(0.3);
    });
  }

  // ── Credentials ───────────────────────────────────────────────────────────
  section(`CREDENTIALS (${credentials.length})`);
  if (credentials.length === 0) {
    doc.font("Helvetica").fontSize(9).fill(GRAY).text("No credentials assigned.", 54);
    doc.moveDown(0.3);
  } else {
    credentials.forEach((c, i) => {
      const typeLabel = c.type === "pin" ? "PIN" : c.type === "nfc" ? "NFC Tag" : "Mobile App";
      const value = c.type === "pin" ? (c.pinValue ? `${c.pinValue}` : "—") : c.type === "nfc" ? (c.nfcToken || "—") : "Enrolled";
      doc.font("Helvetica-Bold").fontSize(9).fill(BLACK).text(`${i + 1}. ${typeLabel}`, 54, doc.y, { continued: true });
      doc.font("Helvetica").fill(GRAY).text(`   ${value}`);
      doc.moveDown(0.3);
    });
  }

  // ── Access Policies ───────────────────────────────────────────────────────
  section(`ACCESS POLICIES (${policyRows.length})`);
  if (policyRows.length === 0) {
    doc.font("Helvetica").fontSize(9).fill(GRAY).text("No access policies assigned.", 54);
    doc.moveDown(0.3);
  } else {
    policyRows.forEach((pr, i) => {
      doc.font("Helvetica-Bold").fontSize(9).fill(BLACK).text(`${i + 1}. ${pr.policy.name}`, 54);
      if (pr.policy.description) {
        doc.font("Helvetica").fontSize(9).fill(GRAY).text(pr.policy.description, 66);
      }
      doc.moveDown(0.3);
    });
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  const footerY = doc.page.height - 40;
  doc.moveTo(50, footerY - 10).lineTo(50 + pageWidth, footerY - 10).strokeColor("#E5E7EB").lineWidth(0.5).stroke();
  doc.font("Helvetica").fontSize(8).fill(GRAY)
    .text("Harpers Preserve HOA — Access Management System — CONFIDENTIAL", 50, footerY, { align: "center", width: pageWidth });

  doc.end();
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
      site: isBuiltinAdmin(req.authUser) ? site : {
        id: site.id, name: site.name, slug: site.slug, isActive: site.isActive,
      },
    };
  });

  res.json(result);
});

// ─── Dry run: simulate a resident sync without writing anything ─────────────

router.post("/residents/:id/sync/dry-run", async (req, res): Promise<void> => {
  const params = DryRunResidentSyncParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const result = await previewResidentSync(params.data.id);
  if (!result) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }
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
