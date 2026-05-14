import { Router, type IRouter } from "express";
import { eq, inArray } from "drizzle-orm";
import { db, residentsTable, unifiSitesTable, residentUnifiAccountsTable } from "@workspace/db";
import { createSiteClient } from "../lib/unifi";
const router: IRouter = Router();

// GET /import/preview — fetch all UniFi users across active sites, mark already-imported ones
router.get("/import/preview", async (_req, res): Promise<void> => {
  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));

  // Build set of already-linked unifi user IDs per site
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

  // Also check legacy single-site unifiUserId column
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

interface ImportEntry {
  siteId: number;
  unifiUserId: string;
  firstName: string;
  lastName: string;
  email?: string;
  unitNumber: string;
  address: string;
}

// POST /import/residents — create resident records from selected UniFi users
router.post("/import/residents", async (req, res): Promise<void> => {
  const body = req.body as { residents?: unknown[] };
  if (!Array.isArray(body?.residents) || body.residents.length === 0) {
    res.status(400).json({ error: "residents must be a non-empty array" });
    return;
  }

  const residents: ImportEntry[] = [];
  for (const item of body.residents) {
    const e = item as Record<string, unknown>;
    if (!e.siteId || !e.unifiUserId || !e.firstName || !e.lastName || !e.unitNumber || !e.address) {
      res.status(400).json({ error: "Each resident must have siteId, unifiUserId, firstName, lastName, unitNumber, address" });
      return;
    }
    residents.push({
      siteId: Number(e.siteId),
      unifiUserId: String(e.unifiUserId),
      firstName: String(e.firstName),
      lastName: String(e.lastName),
      email: e.email ? String(e.email) : "",
      unitNumber: String(e.unitNumber),
      address: String(e.address),
    });
  }
  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];

  // Validate all siteIds exist
  const siteIds: number[] = [...new Set(residents.map((r) => r.siteId))];
  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(inArray(unifiSitesTable.id, siteIds));
  const siteMap = new Map(sites.map((s) => [s.id, s]));

  // Check already-imported unifi user IDs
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

      imported++;
    } catch (err) {
      errors.push(
        `${entry.firstName} ${entry.lastName}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  res.json({ imported, skipped, errors });
});

export default router;
