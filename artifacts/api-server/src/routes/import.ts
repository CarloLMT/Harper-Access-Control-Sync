import { Router, type IRouter } from "express";
import { eq, inArray, and, sql } from "drizzle-orm";
import { GetImportResidentsProgressResponse, ImportResidentsBody } from "@workspace/api-zod";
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
  syncAccountClaimsTable,
  syncCreationAttemptsTable,
} from "@workspace/db";
import { createSiteClient, type UnifiUser, type UnifiSiteClient } from "../lib/unifi";
import {
  assertResidentIdentityAvailable,
  acquireResidentIdentityLocks,
  ResidentIdentityConflictError,
} from "../lib/resident-identity";
import { applyImportPreviewMetadata, ImportPreviewJobCache, selectedImportPreview } from "../lib/import-preview-job";
import {
  ImportResidentsJobConflictError,
  ImportResidentsJobRunError,
  ImportResidentsJobStore,
  type ImportResidentsJobProgress,
  type ImportResidentsJobResult,
} from "../lib/import-residents-job";
import { runBackgroundOperation } from "../lib/dev-maintenance";
import { logger } from "../lib/logger";
import { hasUnresolvedImportReservation } from "../lib/sync-allocation";
import {
  fillMissingResidentFields,
  UnifiImportResolutionIndex,
  type ImportAccountRecord,
  type ImportResidentRecord,
} from "../lib/unifi-import-resolution";
import { inventoryNeedsDetail, projectImportCredentialInventory, type ImportCredentialInventory } from "../lib/unifi-import-inventory";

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
  nfcTokens: string[];
  credentialInventory: ImportCredentialInventory;
};

type ImportPreviewSite = typeof unifiSitesTable.$inferSelect;
const importPreviewJobs = new ImportPreviewJobCache<ImportPreviewSite, ImportPreviewUser>();
const importResidentsJobs = new ImportResidentsJobStore();

async function loadImportIdentityData() {
  const accounts = await db.select().from(residentUnifiAccountsTable);
  const residents = await db.select().from(residentsTable);
  const credentials = await db.select({
    residentId: credentialsTable.residentId,
    type: credentialsTable.type,
    nfcToken: credentialsTable.nfcToken,
  }).from(credentialsTable).where(eq(credentialsTable.type, "nfc"));
  return { accounts, residents, credentials };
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
): Promise<string[]> {
  const warnings: string[] = [];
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
  } catch (error) {
    warnings.push(`access policy enrichment failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return warnings;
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
  const siteRaw = req.query.siteId;
  const siteId = typeof siteRaw === "string" && /^[1-9]\d*$/.test(siteRaw) ? Number(siteRaw) : undefined;
  const retryRaw = req.query.retrySiteId;
  const retrySiteId = typeof retryRaw === "string" && /^[1-9]\d*$/.test(retryRaw) ? Number(retryRaw) : undefined;
  if ((siteRaw !== undefined && (siteId === undefined || !Number.isSafeInteger(siteId))) ||
      (retryRaw !== undefined && (retrySiteId === undefined || !Number.isSafeInteger(retrySiteId) || refresh)) ||
      ((refresh || retrySiteId !== undefined) && siteId === undefined) ||
      (retrySiteId !== undefined && retrySiteId !== siteId)) {
    res.status(400).json({ error: "Select a valid siteId; retrySiteId must match it and cannot be combined with refresh." });
    return;
  }
  const activeScan = importPreviewJobs.get()?.some((site) => site.loading);
  if (activeScan && (refresh || retrySiteId !== undefined) &&
      !importPreviewJobs.get()?.some((site) => site.siteId === siteId && site.loading)) {
    res.status(409).json({ error: "Another site is being scanned. Wait for it to finish before loading this site." });
    return;
  }
  const existing = selectedImportPreview(importPreviewJobs.get(refresh || retrySiteId !== undefined), siteId);
  if (activeScan && existing.length) {
    const { residents, accounts, credentials } = await loadImportIdentityData();
    res.status(202).json(applyImportPreviewMetadata(existing, residents, accounts, credentials));
    return;
  }
  if (existing.length) {
    const { residents, accounts, credentials } = await loadImportIdentityData();
    const current = applyImportPreviewMetadata(existing, residents, accounts, credentials);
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

  const target = sites.find((site) => site.id === siteId);
  if (!target) {
    res.status(400).json({ error: "Selected site is not active or does not exist." });
    return;
  }
  if (retrySiteId !== undefined &&
      !importPreviewJobs.get()?.some((site) => site.siteId === retrySiteId)) {
    res.status(400).json({ error: "No cached scan is available for this active site. Refresh the inventory first." });
    return;
  }

  const results = importPreviewJobs.start(
    [target],
    async (site, onProgress) => {
      const token = process.env[site.tokenEnvKey];
      if (!token) {
        throw new Error(`API token not configured (${site.tokenEnvKey})`);
      }
      const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
      // Keep strict bounded pagination. A later-page failure rejects the whole
      // site and the job cache never exposes a partial importable inventory.
      const users = await client.listUsersStrict((inventoryCount) => {
        onProgress(inventoryCount);
      });
      const projected: ImportPreviewUser[] = [];
      for (const listed of users) {
        // List responses may omit credentials, especially plate inventory.
        // Read only users with incomplete fields, sequentially via the site's
        // throttled client; a failed read never proves an empty inventory.
        let u = listed;
        if (inventoryNeedsDetail(listed)) {
          try {
            u = await client.getUserStrict(listed.id);
          } catch {
            // Preserve fields present in the list and mark the rest unavailable.
          }
        }
        const fromList = projectImportCredentialInventory(listed);
        const fromDetail = projectImportCredentialInventory(u);
        const inventory: ImportCredentialInventory = {
          nfcTokens: fromDetail.nfcTokens ?? fromList.nfcTokens,
          pinToken: fromDetail.pinAvailable ? fromDetail.pinToken : fromList.pinToken,
          pinAvailable: fromDetail.pinAvailable || fromList.pinAvailable,
          touchPassId: fromDetail.touchPassAvailable ? fromDetail.touchPassId : fromList.touchPassId,
          touchPassStatus: fromDetail.touchPassAvailable ? fromDetail.touchPassStatus : fromList.touchPassStatus,
          touchPassAvailable: fromDetail.touchPassAvailable || fromList.touchPassAvailable,
          licensePlates: fromDetail.licensePlates ?? fromList.licensePlates,
          inactiveLicensePlates: fromDetail.inactiveLicensePlates ?? fromList.inactiveLicensePlates,
        };
        projected.push({
          unifiUserId: listed.id,
          firstName: listed.first_name ?? "",
          lastName: listed.last_name ?? "",
          email: listed.user_email || listed.email || "",
          nfcTokens: inventory.nfcTokens ?? [],
          credentialInventory: inventory,
          groups: (listed.groups ?? []).map((g) => g.name),
          credentialCount: (inventory.nfcTokens?.length ?? 0) +
            (inventory.pinToken ? 1 : 0) + (inventory.touchPassStatus === "ACTIVE" && inventory.touchPassId ? 1 : 0),
          licensePlateCount: inventory.licensePlates?.length ?? 0,
          alreadyImported: false,
          existingResidentId: null,
        });
      }
      return projected;
    },
  );

  const { residents, accounts, credentials } = await loadImportIdentityData();
  res.status(202).json(applyImportPreviewMetadata(results, residents, accounts, credentials));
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
  existingResidentId?: number;
}

router.post("/import/residents", async (req, res): Promise<void> => {
  const parsed = ImportResidentsBody.safeParse(req.body);
  if (!parsed.success || parsed.data.residents.length === 0) {
    res.status(400).json({ error: parsed.success ? "residents must be a non-empty array" : parsed.error.message });
    return;
  }
  const residents: ImportEntry[] = parsed.data.residents;
  const selectedSiteId = parsed.data.siteId;
  if (!Number.isSafeInteger(selectedSiteId) || residents.some((entry) => entry.siteId !== selectedSiteId)) {
    res.status(400).json({ error: "All imported accounts must belong to the selected site." });
    return;
  }
  const cachedSites = importPreviewJobs.get();
  if (!cachedSites?.some((site) => site.siteId === selectedSiteId && !site.loading && !site.error)) {
    res.status(400).json({ error: "Load a complete scan for the selected site before importing." });
    return;
  }
  const [activeSite] = await db.select({ id: unifiSitesTable.id }).from(unifiSitesTable)
    .where(and(eq(unifiSitesTable.id, selectedSiteId), eq(unifiSitesTable.isActive, true)));
  if (!activeSite) {
    res.status(400).json({ error: "Selected site is not active or does not exist." });
    return;
  }
  const cachedUsers = new Map((cachedSites ?? []).flatMap((site) =>
    site.loading || site.error ? [] : site.users.map((user) => [`${site.siteId}\0${user.unifiUserId}`, user] as const)));
  for (const entry of residents) {
    if (!Number.isSafeInteger(entry.siteId) || entry.siteId <= 0 ||
        !entry.unifiUserId.trim() ||
        (entry.existingResidentId !== undefined &&
          (!Number.isSafeInteger(entry.existingResidentId) || entry.existingResidentId <= 0))) {
      res.status(400).json({ error: "Site and resident IDs must be positive safe integers, and the controller user ID must be non-empty." });
      return;
    }
  }

  const ownerId = req.authUser!.userId;
  try {
    const job = importResidentsJobs.start(
      ownerId,
      residents.length,
      async (progress) => {
        const result = await runBackgroundOperation(
          "resident import",
           () => runImportResidents(residents, progress, cachedUsers),
        );
        if (!result) {
          throw new Error("Resident import could not start because API maintenance became active.");
        }
        return result;
      },
      (error, job) => {
        logger.error(
          { err: error, importJobId: job.id, profilesCommitted: job.profilesCommitted },
          "Resident import runner stopped unexpectedly",
        );
      },
    );
    res.status(202).json(GetImportResidentsProgressResponse.parse(job));
  } catch (error) {
    if (error instanceof ImportResidentsJobConflictError) {
      res.status(409).json({ error: error.message });
      return;
    }
    throw error;
  }
});

router.get("/import/residents/progress", async (req, res): Promise<void> => {
  const job = importResidentsJobs.getLatest(req.authUser!.userId);
  res.json(GetImportResidentsProgressResponse.parse(job));
});

async function runImportResidents(
  residents: ImportEntry[],
  progress: ImportResidentsJobProgress,
  cachedUsers: Map<string, ImportPreviewUser>,
): Promise<ImportResidentsJobResult> {
  let imported = 0;
  let linked = 0;
  let updated = 0;
  let needsReview = 0;
  let skipped = 0;
  const errors: string[] = [];
  const warnings: string[] = [];

  progress.beginProfiles();
  const siteIds: number[] = [...new Set(residents.map((r) => r.siteId))];
  const sites = await db
    .select()
    .from(unifiSitesTable)
    .where(inArray(unifiSitesTable.id, siteIds));
  const siteMap = new Map(sites.map((s) => [s.id, s]));

  type SavedImport = { entry: ImportEntry; residentId: number; kind: "imported" | "linked" | "updated" };
  const saved: SavedImport[] = [];
  try {
    await db.transaction(async (tx) => {
      // All import requests serialize, while the regular identity locks below
      // also serialize against portal create/edit operations.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('unifi-resident-import', 0))`);
      // Mapping imports and full sync allocations share the same site fence.
      // Acquire sites in sorted order before identity/row locks to avoid cycles.
      for (const siteId of [...new Set(residents.map((entry) => entry.siteId))].sort((a, b) => a - b)) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(1937337955, ${siteId})`);
      }
      await acquireResidentIdentityLocks(tx, residents.map((entry) => ({
        address: entry.unitNumber || entry.address,
        email: entry.email,
      })));

      const currentResidents = await tx.select().from(residentsTable) as ImportResidentRecord[];
      const currentAccounts = await tx.select().from(residentUnifiAccountsTable) as ImportAccountRecord[];
      const allocationClaims = await tx.select().from(syncAccountClaimsTable);
      const creationAttempts = await tx.select().from(syncCreationAttemptsTable);
       const currentCredentials = await tx.select({
         residentId: credentialsTable.residentId, type: credentialsTable.type, nfcToken: credentialsTable.nfcToken,
       }).from(credentialsTable).where(eq(credentialsTable.type, "nfc"));
       const identityIndex = new UnifiImportResolutionIndex(currentResidents, currentAccounts, currentCredentials);

      for (const entry of residents) {
        try {
        if (!siteMap.has(entry.siteId)) {
          errors.push(`Site ${entry.siteId} not found for user ${entry.unifiUserId}`);
          skipped++;
          continue;
        }
         const cached = cachedUsers.get(`${entry.siteId}\0${entry.unifiUserId}`);
         // Only the server's complete scan supplies credential evidence. Never trust
         // client-submitted identifiers for automatic linking.
         const identity = { ...entry, firstName: cached?.firstName ?? entry.firstName,
           lastName: cached?.lastName ?? entry.lastName, email: cached?.email ?? entry.email,
           nfcTokens: cached?.nfcTokens };
         const resolution = identityIndex.resolve(identity);
         const claim = allocationClaims.find((c) => c.siteId === entry.siteId && c.unifiUserId === entry.unifiUserId);
         if ((claim && claim.residentId !== resolution.residentId) || hasUnresolvedImportReservation(
           { ...identity, id: resolution.residentId ?? 0 },
           entry.unifiUserId,
           resolution.residentId,
           creationAttempts.filter((attempt) => attempt.siteId === entry.siteId),
         )) {
           needsReview++;
           skipped++;
           errors.push(`${entry.firstName} ${entry.lastName}: IDENTITY_REVIEW_REQUIRED: console account is reserved for another profile; review its sync creation record.`);
           continue;
         }
        if (resolution.status === "review" || resolution.residentId === null && resolution.status !== "new") {
          needsReview++;
          skipped++;
          errors.push(`${entry.firstName} ${entry.lastName}: ${resolution.reason}`);
          continue;
        }

        if (resolution.status === "new") {
          try {
            await assertResidentIdentityAvailable(tx, [{
              firstName: entry.firstName,
              lastName: entry.lastName,
              address: entry.unitNumber || entry.address,
              email: entry.email,
              role: "resident",
            }]);
          } catch (error) {
            if (!(error instanceof ResidentIdentityConflictError)) throw error;
            needsReview++;
            skipped++;
            errors.push(`${entry.firstName} ${entry.lastName}: ${error.message}`);
            continue;
          }
          const [created] = await tx.insert(residentsTable).values({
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
          }).returning();
          await tx.insert(residentUnifiAccountsTable).values({
            residentId: created.id, siteId: entry.siteId, unifiUserId: entry.unifiUserId,
            syncStatus: "synced", syncedAt: new Date(),
          });
          currentResidents.push(created);
          identityIndex.addResident(created);
          const createdAccount = { residentId: created.id, siteId: entry.siteId, unifiUserId: entry.unifiUserId };
          currentAccounts.push(createdAccount);
          identityIndex.addAccount(createdAccount);
          saved.push({ entry, residentId: created.id, kind: "imported" });
          imported++;
          continue;
        }

        const residentId = resolution.residentId!;
        const resident = currentResidents.find((candidate) => candidate.id === residentId)!;
        // Serialize against archive/profile edits, then refresh the selected
        // resident before deciding whether it is still safe to mutate/link.
        await tx.execute(sql`SELECT id FROM residents WHERE id = ${residentId} FOR UPDATE`);
        const [freshResident] = await tx.select().from(residentsTable)
          .where(eq(residentsTable.id, residentId)).limit(1);
        if (!freshResident || freshResident.archivedAt) {
          needsReview++;
          skipped++;
          errors.push(`${entry.firstName} ${entry.lastName}: selected resident is archived or no longer exists.`);
          continue;
        }
        Object.assign(resident, freshResident);
         const lockedResolution = identityIndex.resolve(identity);
        if ((lockedResolution.status !== "linked" && lockedResolution.status !== "match") ||
            lockedResolution.residentId !== residentId) {
          needsReview++;
          skipped++;
          errors.push(`${entry.firstName} ${entry.lastName}: resident identity changed during import; review the refreshed match.`);
          continue;
        }
        const { patch, conflicts } = fillMissingResidentFields(resident, entry);
        if (Object.keys(patch).length) {
          const mergedResident = { ...resident, ...patch };
          try {
            await assertResidentIdentityAvailable(tx, [{
              firstName: mergedResident.firstName,
              lastName: mergedResident.lastName,
              address: mergedResident.unitNumber || mergedResident.address,
              email: mergedResident.email,
              role: mergedResident.role ?? "resident",
            }], { excludeResidentId: residentId });
          } catch (error) {
            if (!(error instanceof ResidentIdentityConflictError)) throw error;
            needsReview++;
            skipped++;
            errors.push(`${entry.firstName} ${entry.lastName}: ${error.message}`);
            continue;
          }
          await tx.update(residentsTable).set(patch).where(eq(residentsTable.id, residentId));
          Object.assign(resident, patch);
          identityIndex.addResident(resident);
        }
        if (conflicts.length) {
          warnings.push(`${entry.firstName} ${entry.lastName}: kept existing ${conflicts.join(", ")}.`);
        }
        if (resolution.status === "linked") {
          updated++;
          saved.push({ entry, residentId, kind: "updated" });
          continue;
        }
        const existingSiteAccount = currentAccounts.find((account) =>
          account.residentId === residentId && account.siteId === entry.siteId);
        if (existingSiteAccount) {
          await tx.update(residentUnifiAccountsTable).set({
            unifiUserId: entry.unifiUserId, syncStatus: "synced", syncedAt: new Date(),
          }).where(and(
            eq(residentUnifiAccountsTable.residentId, residentId),
            eq(residentUnifiAccountsTable.siteId, entry.siteId),
          ));
          existingSiteAccount.unifiUserId = entry.unifiUserId;
          // This path is rare (legacy null account). Rebuild so the changed
          // source key is visible to later entries in this same batch.
          identityIndex.addAccount(existingSiteAccount);
        } else {
          await tx.insert(residentUnifiAccountsTable).values({
            residentId, siteId: entry.siteId, unifiUserId: entry.unifiUserId,
            syncStatus: "synced", syncedAt: new Date(),
          });
          currentAccounts.push({ residentId, siteId: entry.siteId, unifiUserId: entry.unifiUserId });
          identityIndex.addAccount({ residentId, siteId: entry.siteId, unifiUserId: entry.unifiUserId });
        }
        linked++;
        saved.push({ entry, residentId, kind: "linked" });
        } finally {
          // Counts examined profiles even when validation chooses a continue;
          // these changes are not represented as committed until the transaction returns.
          progress.profileExamined();
        }
      }
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(err instanceof ResidentIdentityConflictError ? message : `Import transaction failed: ${message}`);
    imported = linked = updated = 0;
    skipped = 0;
    needsReview = 0;
    saved.length = 0;
    throw new ImportResidentsJobRunError(
      "Profile transaction rolled back; no profile or account changes from this import were saved.",
      { imported, linked, updated, needsReview, skipped, errors, warnings },
    );
  }

  const result = { imported, linked, updated, needsReview, skipped, errors, warnings };
  progress.profilesCommitted(result);

  // Enrichment is deliberately after the identity transaction: a controller
  // outage must not roll back a safe profile/link decision.
  progress.beginEnrichment(saved.length);
  for (const { entry, residentId } of saved) {
    const site = siteMap.get(entry.siteId)!;
    progress.enrichmentStarted(site.name);
    try {
      const token = process.env[site.tokenEnvKey];
      if (!token) {
        warnings.push(`${entry.firstName} ${entry.lastName}: ${site.name} token is not configured; enrichment was not run.`);
        continue;
      }
      const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
      const enrichmentWarnings = await syncUserData(residentId, await client.getUser(entry.unifiUserId), client);
      warnings.push(...enrichmentWarnings.map((warning) => `${entry.firstName} ${entry.lastName}: ${warning}`));
    } catch (err) {
      warnings.push(`${entry.firstName} ${entry.lastName}: enrichment failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      progress.enrichmentFinished();
    }
  }

  // ── Sync group memberships for all imported sites ──
  const savedSiteIds = new Set(saved.map(({ entry }) => entry.siteId));
  const savedSites = [...siteMap.values()].filter((candidate) => savedSiteIds.has(candidate.id));
  progress.beginGroups(savedSites.length);
  for (const site of savedSites) {
    progress.groupStarted(site.name);
    try {
      const token = process.env[site.tokenEnvKey];
      if (!token) continue; // Per-resident warnings above already expose this.
      const client = createSiteClient(site.slug, token, site.bridgeHost ?? undefined);
      await syncGroupsForSite(client, site.id);
    } catch (err) {
      warnings.push(`${site.name}: group enrichment failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      progress.groupFinished();
    }
  }

  return result;
}

// ─── POST /import/pull-from-unifi ─────────────────────────────────────────────
// Re-syncs groups, credentials, and license plates for ALL already-imported
// residents from their respective UniFi sites.

router.post("/import/pull-from-unifi", async (req, res): Promise<void> => {
  const raw = req.query.siteId;
  const siteId = typeof raw === "string" && /^[1-9]\d*$/.test(raw) ? Number(raw) : undefined;
  if (siteId === undefined || !Number.isSafeInteger(siteId)) {
    res.status(400).json({ error: "Select a valid siteId." });
    return;
  }
  const sites = await db.select().from(unifiSitesTable)
    .where(and(eq(unifiSitesTable.isActive, true), eq(unifiSitesTable.id, siteId)));
  if (!sites.length) {
    res.status(400).json({ error: "Selected site is not active or does not exist." });
    return;
  }
  const accounts = await db
    .select({
      residentId: residentUnifiAccountsTable.residentId,
      siteId: residentUnifiAccountsTable.siteId,
      unifiUserId: residentUnifiAccountsTable.unifiUserId,
    })
    .from(residentUnifiAccountsTable)
    .where(and(eq(residentUnifiAccountsTable.syncStatus, "synced"),
      eq(residentUnifiAccountsTable.siteId, siteId)));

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
        const policyWarnings = await syncUserData(acc.residentId, fullUser, client);
        if (policyWarnings.length > 0) {
          failed++;
          errors.push(...policyWarnings.map((warning) => `Resident #${acc.residentId}: ${warning}`));
        } else {
          synced++;
        }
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
