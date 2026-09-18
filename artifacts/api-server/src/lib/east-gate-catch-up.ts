import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  db,
  residentsTable,
  residentUnifiAccountsTable,
  syncBatchMembersTable,
  tenantRegistrationsTable,
  unifiSitesTable,
} from "@workspace/db";

export const EAST_GATE_SLUG = "east-gate-nvr";
export const WEST_GATE_SLUG = "west-gate-nvr";

type SyncStatus = "not_synced" | "pending" | "synced" | "error";

export interface EastGateCatchUpRow {
  id: number;
  firstName: string;
  lastName: string;
  address: string | null;
  eastStatus: SyncStatus;
  eastError: string | null;
  batchId: string | null;
  eligible: boolean;
  blockedReason: string | null;
}

export interface EastGateCatchUpStatus {
  checkedAt: Date;
  readyCount: number;
  blockedCount: number;
  sitesAvailable: boolean;
  rows: EastGateCatchUpRow[];
  eastSiteId: number | null;
}

export class ExclusiveStartGuard {
  private reserved = false;

  tryAcquire(): (() => void) | null {
    if (this.reserved) return null;
    this.reserved = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.reserved = false;
    };
  }
}

export function recordCatchUpRecheckSkip(
  job: { completed: number; failed: number; stopRequested: boolean; lastError?: string },
  reason: string,
): void {
  job.completed++;
  job.failed++;
  job.stopRequested = true;
  job.lastError = reason;
}

export function validateEastGateCatchUpSelection(
  rawIds: unknown,
  forceWasProvided: boolean,
  siteSlugs: string[] | null,
): { residentIds: number[] } | { error: string } {
  if (
    !Array.isArray(rawIds) ||
    rawIds.length < 1 ||
    rawIds.some((id) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) ||
    new Set(rawIds).size !== rawIds.length
  ) {
    return { error: "Catch-up requires unique positive safe integer residentIds" };
  }
  if (forceWasProvided) return { error: "Catch-up cannot be combined with force" };
  if (siteSlugs?.length !== 1 || siteSlugs[0] !== EAST_GATE_SLUG) {
    return { error: `Catch-up must target exactly siteSlug=${EAST_GATE_SLUG}` };
  }
  return { residentIds: rawIds as number[] };
}

export function planEastGateCatchUpBatches(
  residentIds: number[],
  existingMembers: Array<{ residentId: number; batchId: string }>,
  createBatchId: () => string,
): {
  touchedBatchIds: string[];
  unassignedResidentIds: number[];
  createdBatchId: string | null;
} {
  const existingBatchByResidentId = new Map(
    existingMembers.map((member) => [member.residentId, member.batchId]),
  );
  const touchedBatchIds = [...new Set(existingMembers.map((member) => member.batchId))];
  const unassignedResidentIds = residentIds.filter((id) => !existingBatchByResidentId.has(id));
  const createdBatchId = unassignedResidentIds.length > 0 ? createBatchId() : null;
  if (createdBatchId) touchedBatchIds.push(createdBatchId);
  return { touchedBatchIds, unassignedResidentIds, createdBatchId };
}

export function eastGateCatchUpBlockedReason(input: {
  eastStatus: SyncStatus;
  selfRegistered: boolean;
  residentType: string | null;
  leaseExpiresAt: Date | null;
  latestRegistrationApproved: boolean;
}, now: Date): string | null {
  if (input.selfRegistered) return "Self-registered resident is awaiting staff approval";
  if (input.residentType === "tenant" && (!input.leaseExpiresAt || input.leaseExpiresAt <= now)) {
    return "Tenant lease is missing or has expired";
  }
  if (input.residentType === "tenant" && !input.latestRegistrationApproved) {
    return "Tenant's latest registration is not approved";
  }
  return null;
}

/**
 * Reads the current, stored per-site state only. This helper never contacts a
 * console and is shared by the preview, route validation, and worker recheck.
 */
export async function getEastGateCatchUpStatus(
  residentIds?: number[],
  now = new Date(),
): Promise<EastGateCatchUpStatus> {
  const sites = await db
    .select({ id: unifiSitesTable.id, slug: unifiSitesTable.slug })
    .from(unifiSitesTable)
    .where(and(
      eq(unifiSitesTable.isActive, true),
      inArray(unifiSitesTable.slug, [EAST_GATE_SLUG, WEST_GATE_SLUG]),
    ));
  const eastSite = sites.find((site) => site.slug === EAST_GATE_SLUG);
  const westSite = sites.find((site) => site.slug === WEST_GATE_SLUG);
  const sitesAvailable = Boolean(eastSite && westSite);

  if (!eastSite || !westSite || residentIds?.length === 0) {
    return {
      checkedAt: now,
      readyCount: 0,
      blockedCount: 0,
      sitesAvailable,
      rows: [],
      eastSiteId: eastSite?.id ?? null,
    };
  }

  const residents = await db
    .select({
      id: residentsTable.id,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      address: residentsTable.address,
      residentType: residentsTable.residentType,
      selfRegistered: residentsTable.selfRegistered,
      leaseExpiresAt: residentsTable.leaseExpiresAt,
    })
    .from(residentsTable)
    .where(and(
      isNull(residentsTable.archivedAt),
      ...(residentIds ? [inArray(residentsTable.id, residentIds)] : []),
    ));
  if (residents.length === 0) {
    return { checkedAt: now, readyCount: 0, blockedCount: 0, sitesAvailable, rows: [], eastSiteId: eastSite.id };
  }

  const ids = residents.map((resident) => resident.id);
  const [accounts, approvedRegistrations, memberships] = await Promise.all([
    db
      .select({
        residentId: residentUnifiAccountsTable.residentId,
        siteId: residentUnifiAccountsTable.siteId,
        syncStatus: residentUnifiAccountsTable.syncStatus,
        syncError: residentUnifiAccountsTable.syncError,
      })
      .from(residentUnifiAccountsTable)
      .where(and(
        inArray(residentUnifiAccountsTable.residentId, ids),
        inArray(residentUnifiAccountsTable.siteId, [eastSite.id, westSite.id]),
      )),
    db
      .select({ residentId: tenantRegistrationsTable.residentId })
      .from(tenantRegistrationsTable)
      .where(and(
        inArray(tenantRegistrationsTable.residentId, ids),
        eq(tenantRegistrationsTable.isLatest, true),
        eq(tenantRegistrationsTable.status, "approved"),
      )),
    db
      .select({
        residentId: syncBatchMembersTable.residentId,
        batchId: syncBatchMembersTable.batchId,
      })
      .from(syncBatchMembersTable)
      .where(inArray(syncBatchMembersTable.residentId, ids)),
  ]);

  const accountByKey = new Map(accounts.map((account) => [`${account.residentId}:${account.siteId}`, account]));
  const approvedTenantIds = new Set(approvedRegistrations.map((registration) => registration.residentId));
  const batchByResidentId = new Map(memberships.map((membership) => [membership.residentId, membership.batchId]));

  const rows = residents.flatMap((resident): EastGateCatchUpRow[] => {
    const west = accountByKey.get(`${resident.id}:${westSite.id}`);
    const east = accountByKey.get(`${resident.id}:${eastSite.id}`);
    if (west?.syncStatus !== "synced" || east?.syncStatus === "synced") return [];

    const blockedReason = eastGateCatchUpBlockedReason({
      eastStatus: east?.syncStatus ?? "not_synced",
      selfRegistered: resident.selfRegistered,
      residentType: resident.residentType,
      leaseExpiresAt: resident.leaseExpiresAt,
      latestRegistrationApproved: approvedTenantIds.has(resident.id),
    }, now);

    return [{
      id: resident.id,
      firstName: resident.firstName,
      lastName: resident.lastName,
      address: resident.address,
      eastStatus: east?.syncStatus ?? "not_synced",
      eastError: east?.syncError ?? null,
      batchId: batchByResidentId.get(resident.id) ?? null,
      eligible: blockedReason === null,
      blockedReason,
    }];
  }).sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.id - b.id);

  return {
    checkedAt: now,
    readyCount: rows.filter((row) => row.eligible).length,
    blockedCount: rows.filter((row) => !row.eligible).length,
    sitesAvailable,
    rows,
    eastSiteId: eastSite.id,
  };
}