import { Router, type IRouter } from "express";
import { eq, inArray, and } from "drizzle-orm";
import {
  db,
  residentsTable,
  unifiSitesTable,
  residentUnifiAccountsTable,
  groupsTable,
  residentGroupsTable,
  credentialsTable,
  vehiclesTable,
} from "@workspace/db";
import { createSiteClient, type UnifiUser } from "../lib/unifi";

const router: IRouter = Router();

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Find-or-create a local group by name; returns local group id. */
async function ensureGroup(name: string, unifiGroupId?: string): Promise<number> {
  const existing = await db
    .select()
    .from(groupsTable)
    .where(eq(groupsTable.name, name))
    .limit(1);
  if (existing[0]) {
    if (unifiGroupId && !existing[0].unifiGroupId) {
      await db.update(groupsTable).set({ unifiGroupId }).where(eq(groupsTable.id, existing[0].id));
    }
    return existing[0].id;
  }
  const [created] = await db
    .insert(groupsTable)
    .values({ name, unifiGroupId: unifiGroupId ?? null })
    .returning();
  return created.id;
}

/** Assign a resident to a group (idempotent). */
async function assignGroup(residentId: number, groupId: number) {
  await db.insert(residentGroupsTable).values({ residentId, groupId }).onConflictDoNothing();
}

/** Sync all data from a UniFi user object into local records for an existing resident. */
async function syncUserData(residentId: number, user: UnifiUser) {
  // ── Groups ──
  const userGroups = user.groups ?? [];
  for (const g of userGroups) {
    const groupId = await ensureGroup(g.name, g.id);
    await assignGroup(residentId, groupId);
  }

  // ── Credentials ──
  // Normalize: credentials may be nested under .credentials or at top level
  const creds = user.credentials ?? {};
  const nfcTokens = creds.nfc_tokens ?? user.nfc_tokens ?? [];
  const pinCode = creds.pin_code ?? user.pin_code ?? null;
  const mobileTokens = creds.mobile_tokens ?? user.mobile_tokens ?? [];
  const licensePlates = creds.license_plates ?? user.license_plates ?? [];

  for (const nfc of nfcTokens) {
    if (!nfc.token && !nfc.nfc_token) continue;
    const token = nfc.token ?? nfc.nfc_token ?? "";
    const label = nfc.alias ?? "NFC Card";
    // Only insert if not already present
    const existing = await db
      .select()
      .from(credentialsTable)
      .where(and(eq(credentialsTable.residentId, residentId), eq(credentialsTable.nfcToken, token)))
      .limit(1);
    if (!existing[0]) {
      await db.insert(credentialsTable).values({
        residentId,
        type: "nfc",
        label,
        nfcToken: token,
      });
    }
  }

  if (pinCode && pinCode.pin_code) {
    const existing = await db
      .select()
      .from(credentialsTable)
      .where(and(eq(credentialsTable.residentId, residentId), eq(credentialsTable.type, "pin")))
      .limit(1);
    if (!existing[0]) {
      await db.insert(credentialsTable).values({
        residentId,
        type: "pin",
        label: "PIN",
        pinValue: pinCode.pin_code,
      });
    }
  }

  for (const _mobile of mobileTokens) {
    const existing = await db
      .select()
      .from(credentialsTable)
      .where(and(eq(credentialsTable.residentId, residentId), eq(credentialsTable.type, "mobile_app")))
      .limit(1);
    if (!existing[0]) {
      await db.insert(credentialsTable).values({
        residentId,
        type: "mobile_app",
        label: "Mobile App",
      });
    }
  }

  // ── Vehicles (license plates from UniFi LPR) ──
  for (const lp of licensePlates) {
    const plate = lp.license_plate_number;
    if (!plate) continue;
    const existing = await db
      .select()
      .from(vehiclesTable)
      .where(and(eq(vehiclesTable.residentId, residentId), eq(vehiclesTable.licensePlate, plate)))
      .limit(1);
    if (!existing[0]) {
      await db.insert(vehiclesTable).values({
        residentId,
        licensePlate: plate,
        make: "",
        model: "",
        color: "",
        state: "",
      });
    }
  }
}

// ─── GET /import/preview ──────────────────────────────────────────────────────

router.get("/import/preview", async (_req, res): Promise<void> => {
  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));

  const accounts = await db.select().from(residentUnifiAccountsTable);
  const linkedBySite = new Map<number, Set<string>>();
  const residentBySiteUser = new Map<string, number>();
  for (const acc of accounts) {
    if (!linkedBySite.has(acc.siteId)) linkedBySite.set(acc.siteId, new Set());
    if (acc.unifiUserId) {
      linkedBySite.get(acc.siteId)!.add(acc.unifiUserId);
      residentBySiteUser.set(`${acc.siteId}:${acc.unifiUserId}`, acc.residentId);
    }
  }

  const residentsWithLegacyId = await db
    .select({ id: residentsTable.id, unifiUserId: residentsTable.unifiUserId })
    .from(residentsTable);
  const legacyLinked = new Set(
    residentsWithLegacyId.filter((r) => r.unifiUserId).map((r) => r.unifiUserId!)
  );

  const results = await Promise.all(
    sites.map(async (site) => {
      const token = process.env[site.tokenEnvKey];
      if (!token) {
        return {
          siteId: site.id,
          siteName: site.name,
          siteSlug: site.slug,
          users: [],
          error: `API token not configured (${site.tokenEnvKey})`,
        };
      }
      try {
        const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
        const users = await client.listUsers();
        const linked = linkedBySite.get(site.id) ?? new Set();

        return {
          siteId: site.id,
          siteName: site.name,
          siteSlug: site.slug,
          error: null,
          users: users.map((u) => {
            const alreadyImported = linked.has(u.id) || legacyLinked.has(u.id);
            const key = `${site.id}:${u.id}`;
            return {
              unifiUserId: u.id,
              firstName: u.first_name ?? "",
              lastName: u.last_name ?? "",
              email: u.email ?? "",
              groups: (u.groups ?? []).map((g) => g.name),
              credentialCount:
                (u.credentials?.nfc_tokens?.length ?? u.nfc_tokens?.length ?? 0) +
                (u.credentials?.pin_code ?? u.pin_code ? 1 : 0) +
                (u.credentials?.mobile_tokens?.length ?? u.mobile_tokens?.length ?? 0),
              licensePlateCount: (u.credentials?.license_plates?.length ?? u.license_plates?.length ?? 0),
              alreadyImported,
              existingResidentId: residentBySiteUser.get(key) ?? null,
            };
          }),
        };
      } catch (err) {
        return {
          siteId: site.id,
          siteName: site.name,
          siteSlug: site.slug,
          users: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })
  );

  res.json(results);
});

// ─── POST /import/residents ───────────────────────────────────────────────────

interface ImportEntry {
  siteId: number;
  unifiUserId: string;
  firstName: string;
  lastName: string;
  email?: string;
  unitNumber: string;
  address: string;
}

router.post("/import/residents", async (req, res): Promise<void> => {
  const body = req.body as { residents?: unknown[] };
  if (!Array.isArray(body?.residents) || body.residents.length === 0) {
    res.status(400).json({ error: "residents must be a non-empty array" });
    return;
  }

  const residents: ImportEntry[] = [];
  for (const item of body.residents) {
    const e = item as Record<string, unknown>;
    if (!e.siteId || !e.unifiUserId) {
      res.status(400).json({ error: "Each resident must have siteId and unifiUserId" });
      return;
    }
    residents.push({
      siteId: Number(e.siteId),
      unifiUserId: String(e.unifiUserId),
      firstName: e.firstName ? String(e.firstName) : "Unknown",
      lastName: e.lastName ? String(e.lastName) : "Unknown",
      email: e.email ? String(e.email) : "",
      unitNumber: e.unitNumber ? String(e.unitNumber) : "",
      address: e.address ? String(e.address) : "",
    });
  }

  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];

  const siteIds: number[] = [...new Set(residents.map((r) => r.siteId))];
  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(inArray(unifiSitesTable.id, siteIds));
  const siteMap = new Map(sites.map((s) => [s.id, s]));

  const accounts = await db.select().from(residentUnifiAccountsTable);
  const alreadyLinked = new Set(
    accounts
      .filter((a) => a.unifiUserId)
      .map((a) => `${a.siteId}:${a.unifiUserId}`)
  );

  for (const entry of residents) {
    const key = `${entry.siteId}:${entry.unifiUserId}`;
    if (alreadyLinked.has(key)) {
      skipped++;
      continue;
    }
    const site = siteMap.get(entry.siteId);
    if (!site) {
      errors.push(`Site ${entry.siteId} not found for user ${entry.unifiUserId}`);
      continue;
    }

    try {
      const [resident] = await db
        .insert(residentsTable)
        .values({
          firstName: entry.firstName,
          lastName: entry.lastName,
          unitNumber: entry.unitNumber,
          address: entry.address,
          email: entry.email || "",
          phone: "",
          role: "resident",
          unifiUserId: entry.unifiUserId,
          syncStatus: "synced",
          syncedAt: new Date(),
        })
        .returning();

      await db.insert(residentUnifiAccountsTable).values({
        residentId: resident.id,
        siteId: entry.siteId,
        unifiUserId: entry.unifiUserId,
        syncStatus: "synced",
        syncedAt: new Date(),
      });

      // ── Pull full user details from UniFi and sync groups/credentials ──
      const token = process.env[site.tokenEnvKey];
      if (token) {
        try {
          const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
          const fullUser = await client.getUser(entry.unifiUserId);
          await syncUserData(resident.id, fullUser);
        } catch {
          // Non-fatal — resident was created, just couldn't enrich data
        }
      }

      imported++;
    } catch (err) {
      errors.push(
        `${entry.firstName} ${entry.lastName}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  res.json({ imported, skipped, errors });
});

// ─── POST /import/pull-from-unifi ─────────────────────────────────────────────
// Re-syncs groups, credentials, and license plates for ALL already-imported
// residents from their respective UniFi sites.

router.post("/import/pull-from-unifi", async (_req, res): Promise<void> => {
  const accounts = await db
    .select({
      residentId: residentUnifiAccountsTable.residentId,
      siteId: residentUnifiAccountsTable.siteId,
      unifiUserId: residentUnifiAccountsTable.unifiUserId,
    })
    .from(residentUnifiAccountsTable)
    .where(eq(residentUnifiAccountsTable.syncStatus, "synced"));

  const sites = await db.select().from(unifiSitesTable).where(eq(unifiSitesTable.isActive, true));
  const siteMap = new Map(sites.map((s) => [s.id, s]));

  // Group accounts by site so we only create one client per site
  const bySite = new Map<number, typeof accounts>();
  for (const acc of accounts) {
    if (!acc.unifiUserId) continue;
    if (!bySite.has(acc.siteId)) bySite.set(acc.siteId, []);
    bySite.get(acc.siteId)!.push(acc);
  }

  let synced = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const [siteId, siteAccounts] of bySite) {
    const site = siteMap.get(siteId);
    if (!site) continue;
    const token = process.env[site.tokenEnvKey];
    if (!token) {
      errors.push(`${site.name}: token not configured`);
      failed += siteAccounts.length;
      continue;
    }

    const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);

    for (const acc of siteAccounts) {
      if (!acc.unifiUserId) continue;
      try {
        const fullUser = await client.getUser(acc.unifiUserId);
        await syncUserData(acc.residentId, fullUser);
        synced++;
      } catch (err) {
        failed++;
        errors.push(`Resident #${acc.residentId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  res.json({ synced, failed, errors });
});

export default router;
