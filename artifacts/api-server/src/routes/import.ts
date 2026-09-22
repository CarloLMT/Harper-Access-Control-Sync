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
  accessPoliciesTable,
  residentAccessPoliciesTable,
} from "@workspace/db";
import { createSiteClient, type UnifiUser, type UnifiSiteClient } from "../lib/unifi";
import {
  assertResidentIdentityAvailable,
  ResidentIdentityConflictError,
} from "../lib/resident-identity";
import { applyImportPreviewLinks, ImportPreviewJobCache } from "../lib/import-preview-job";

const router: IRouter = Router();

type ImportPreviewUser = {
  unifiUserId: string;
  firstName: string;
  lastName: string;
  email: string;
  groups: string[];
  credentialCount: number;
  licensePlateCount: number;
  alreadyImported: boolean;
  existingResidentId: number | null;
};

type ImportPreviewSite = typeof unifiSitesTable.$inferSelect;
const importPreviewJobs = new ImportPreviewJobCache<ImportPreviewSite, ImportPreviewUser>();

async function loadImportPreviewLinks() {
  const accounts = await db.select().from(residentUnifiAccountsTable);
  const linkedBySite = new Map<number, Set<string>>();
  const residentsBySiteUser = new Map<number, Map<string, number>>();
  for (const account of accounts) {
    if (!linkedBySite.has(account.siteId)) linkedBySite.set(account.siteId, new Set());
    if (!residentsBySiteUser.has(account.siteId)) residentsBySiteUser.set(account.siteId, new Map());
    if (account.unifiUserId) {
      linkedBySite.get(account.siteId)!.add(account.unifiUserId);
      residentsBySiteUser.get(account.siteId)!.set(account.unifiUserId, account.residentId);
    }
  }

  const residentsWithLegacyId = await db
    .select({ unifiUserId: residentsTable.unifiUserId })
    .from(residentsTable);
  const legacyLinked = new Set(
    residentsWithLegacyId.filter((resident) => resident.unifiUserId).map((resident) => resident.unifiUserId!)
  );
  return { linkedBySite, residentsBySiteUser, legacyLinked };
}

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

/** Find-or-create a local access policy by UniFi policy ID; returns local policy id. */
async function ensureAccessPolicy(unifiPolicyId: string, name: string): Promise<number> {
  const existing = await db
    .select()
    .from(accessPoliciesTable)
    .where(eq(accessPoliciesTable.unifiPolicyId, unifiPolicyId))
    .limit(1);
  if (existing[0]) return existing[0].id;
  const [created] = await db
    .insert(accessPoliciesTable)
    .values({ name, unifiPolicyId, location: "all_access" })
    .returning();
  return created.id;
}

/** Assign a resident to an access policy (idempotent). */
async function assignAccessPolicy(residentId: number, policyId: number) {
  await db
    .insert(residentAccessPoliciesTable)
    .values({ residentId, policyId })
    .onConflictDoNothing();
}

/**
 * Sync all data from a UniFi user into local records for an existing resident.
 * Handles: NFC cards, PIN code, Touch Pass (mobile), groups, and access policies.
 */
async function syncUserData(
  residentId: number,
  user: UnifiUser,
  client: UnifiSiteClient,
) {
  // ── Groups ──
  // Groups are only present on some UniFi controller versions/firmware.
  // The Developer API on most controllers does NOT expose group memberships.
  const userGroups = user.groups ?? [];
  for (const g of userGroups) {
    const groupId = await ensureGroup(g.name, g.id);
    await assignGroup(residentId, groupId);
  }

  // ── NFC Cards ──
  // UniFi Developer API returns NFC credentials as `nfc_cards`.
  // Each card has { id, token, type } where `token` is the raw NFC token string.
  const nfcCards = user.nfc_cards ?? [];
  for (const card of nfcCards) {
    const token = card.token;
    if (!token) continue;
    const label = card.alias || (card.type === "id_card" ? "NFC Card" : "NFC Card");
    const existing = await db
      .select()
      .from(credentialsTable)
      .where(and(eq(credentialsTable.residentId, residentId), eq(credentialsTable.nfcToken, token)))
      .limit(1);
    if (!existing[0]) {
      await db.insert(credentialsTable).values({ residentId, type: "nfc", label, nfcToken: token });
    }
  }

  // ── PIN Code ──
  // UniFi returns pin_code as { token: "<hashed_value>" } when set, or null.
  // We store the hashed token as the PIN credential identifier.
  const pinCode = user.pin_code;
  if (pinCode?.token) {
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
        pinValue: pinCode.token,
      });
    }
  }

  // ── Touch Pass (Mobile) ──
  // UniFi returns touch_pass with bundles for users who have the mobile app active.
  // We sync one mobile_app credential per resident when Touch Pass is ACTIVE.
  const touchPass = user.touch_pass;
  if (touchPass?.status === "ACTIVE" && touchPass.id) {
    const existing = await db
      .select()
      .from(credentialsTable)
      .where(and(eq(credentialsTable.residentId, residentId), eq(credentialsTable.type, "mobile_app")))
      .limit(1);
    if (!existing[0]) {
      const deviceCount = touchPass.bundles?.filter((b) => b.bundle_status === "ACTIVE").length ?? 0;
      const label = deviceCount > 1 ? `Touch Pass (${deviceCount} devices)` : "Touch Pass";
      await db.insert(credentialsTable).values({
        residentId,
        type: "mobile_app",
        label,
        nfcToken: touchPass.id, // use touch_pass.id as stable unique identifier
      });
    }
  }

  // ── Access Policies ──
  // Call the dedicated per-user endpoint to get assigned access policies.
  // This works even when the Developer API does not embed policies in the user object.
  try {
    const policies = await client.getUserAccessPolicies(user.id);
    for (const policy of policies) {
      if (!policy.id) continue;
      const localPolicyId = await ensureAccessPolicy(policy.id, policy.name);
      await assignAccessPolicy(residentId, localPolicyId);
    }
  } catch {
    // Non-fatal — credentials already synced above
  }
}

/**
 * Sync all group memberships for a site.
 * Strategy: fetch all groups, get each group's members, match to local residents by unifiUserId.
 * This is more efficient than per-user group lookup and works around the missing
 * /users/:id/groups endpoint on this firmware version.
 */
async function syncGroupsForSite(client: UnifiSiteClient, siteId: number): Promise<void> {
  // Build a map of unifiUserId → local residentId for this site
  const accounts = await db
    .select({ residentId: residentUnifiAccountsTable.residentId, unifiUserId: residentUnifiAccountsTable.unifiUserId })
    .from(residentUnifiAccountsTable)
    .where(eq(residentUnifiAccountsTable.siteId, siteId));
  const unifiToResident = new Map<string, number>(
    accounts.filter((a) => a.unifiUserId).map((a) => [a.unifiUserId!, a.residentId]),
  );
  if (unifiToResident.size === 0) return;

  // Fetch all groups from UniFi
  const groups = await client.listUserGroups();
  if (groups.length === 0) return;

  // For each group, get members and assign to matched local residents
  for (const group of groups) {
    const localGroupId = await ensureGroup(group.name, group.id);
    const members = await client.getGroupMembers(group.id);
    for (const member of members) {
      const residentId = unifiToResident.get(member.id);
      if (residentId !== undefined) {
        await assignGroup(residentId, localGroupId);
      }
    }
  }
}

// ─── GET /import/preview ──────────────────────────────────────────────────────

router.get("/import/preview", async (req, res): Promise<void> => {
  const refresh = req.query.refresh === "true" || req.query.refresh === "1";
  const retryRaw = req.query.retrySiteId;
  const retrySiteId = typeof retryRaw === "string" && /^[1-9]\d*$/.test(retryRaw) ? Number(retryRaw) : undefined;
  if (retryRaw !== undefined && (retrySiteId === undefined || !Number.isSafeInteger(retrySiteId) || refresh)) {
    res.status(400).json({ error: "Provide a positive retrySiteId without refresh." });
    return;
  }
  const existing = importPreviewJobs.get(refresh || retrySiteId !== undefined);
  if (existing) {
    const { residentsBySiteUser, legacyLinked } = await loadImportPreviewLinks();
    const current = applyImportPreviewLinks(existing, residentsBySiteUser, legacyLinked);
    res.status(current.some((site) => site.loading) ? 202 : 200).json(current);
    return;
  }

  // Page loads, polling, focus refetches, and post-import linkage refreshes
  // are passive. Only an explicit refresh may contact the controllers.
  if (!refresh && retrySiteId === undefined) {
    res.json([]);
    return;
  }

  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(eq(unifiSitesTable.isActive, true));

  if (retrySiteId !== undefined &&
      (!sites.some((site) => site.id === retrySiteId) ||
       !importPreviewJobs.get()?.some((site) => site.siteId === retrySiteId && site.error))) {
    res.status(400).json({ error: "No failed scan is available for this active site. Refresh the inventory first." });
    return;
  }

  const { linkedBySite, residentsBySiteUser, legacyLinked } = await loadImportPreviewLinks();
  const residentBySiteUser = new Map<string, number>();
  for (const [siteId, residentsByUser] of residentsBySiteUser) {
    for (const [unifiUserId, residentId] of residentsByUser) {
      residentBySiteUser.set(`${siteId}:${unifiUserId}`, residentId);
    }
  }

  const results = importPreviewJobs.start(
    sites,
    async (site, onProgress) => {
      const token = process.env[site.tokenEnvKey];
      if (!token) {
        throw new Error(`API token not configured (${site.tokenEnvKey})`);
      }
      const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
      // Keep strict 100-user pagination. A later-page failure rejects the whole
      // site and the job cache never exposes a partial importable inventory.
      const users = await client.listUsersStrict((inventoryCount) => {
        onProgress(inventoryCount);
      });
      const linked = linkedBySite.get(site.id) ?? new Set();

      return users.map((u) => {
        const alreadyImported = linked.has(u.id) || legacyLinked.has(u.id);
        const key = `${site.id}:${u.id}`;
        return {
          unifiUserId: u.id,
          firstName: u.first_name ?? "",
          lastName: u.last_name ?? "",
          email: u.email ?? "",
          groups: (u.groups ?? []).map((g) => g.name),
          credentialCount:
            (u.nfc_cards?.length ?? 0) +
            (u.pin_code ? 1 : 0) +
            (u.touch_pass ? 1 : 0),
          licensePlateCount: 0,
          alreadyImported,
          existingResidentId: residentBySiteUser.get(key) ?? null,
        };
      });
    },
    retrySiteId,
  );

  res.status(202).json(results);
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
      const resident = await db.transaction(async (tx) => {
        await assertResidentIdentityAvailable(tx, [{
          firstName: entry.firstName,
          lastName: entry.lastName,
          address: entry.unitNumber || entry.address,
          email: entry.email,
          role: "resident",
        }]);

        const [created] = await tx
          .insert(residentsTable)
          .values({
            firstName: entry.firstName,
            lastName: entry.lastName,
            unitNumber: entry.unitNumber,
            address: entry.address,
            email: entry.email || "",
            phone: "",
            role: "resident",
            source: "unifi_import",
            unifiUserId: entry.unifiUserId,
            syncStatus: "synced",
            syncedAt: new Date(),
          })
          .returning();

        await tx.insert(residentUnifiAccountsTable).values({
          residentId: created.id,
          siteId: entry.siteId,
          unifiUserId: entry.unifiUserId,
          syncStatus: "synced",
          syncedAt: new Date(),
        });
        return created;
      });

      // ── Pull full user details from UniFi and sync credentials/policies ──
      const token = process.env[site.tokenEnvKey];
      if (token) {
        try {
          const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
          const fullUser = await client.getUser(entry.unifiUserId);
          await syncUserData(resident.id, fullUser, client);
        } catch {
          // Non-fatal — resident was created, just couldn't enrich data
        }
      }

      imported++;
    } catch (err) {
      if (err instanceof ResidentIdentityConflictError) skipped++;
      errors.push(
        `${entry.firstName} ${entry.lastName}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // ── Sync group memberships for all imported sites ──
  for (const site of [...siteMap.values()]) {
    const token = process.env[site.tokenEnvKey];
    if (!token) continue;
    try {
      const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
      await syncGroupsForSite(client, site.id);
    } catch {
      // Non-fatal — groups sync after credentials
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

    // Sync credentials and access policies per resident
    for (const acc of siteAccounts) {
      if (!acc.unifiUserId) continue;
      try {
        const fullUser = await client.getUser(acc.unifiUserId);
        await syncUserData(acc.residentId, fullUser, client);
        synced++;
      } catch (err) {
        failed++;
        errors.push(`Resident #${acc.residentId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Sync group memberships for the whole site in one bulk pass
    try {
      await syncGroupsForSite(client, siteId);
    } catch (err) {
      errors.push(`${site.name} groups: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  res.json({ synced, failed, errors });
});

export default router;
