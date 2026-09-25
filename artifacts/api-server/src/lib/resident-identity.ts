import { and, isNull, sql } from "drizzle-orm";
import { db, residentsTable } from "@workspace/db";
import { areResidentsNotDuplicates, assertResidentNotMergeLocked } from "./duplicate-guards";

export const RESIDENT_IDENTITY_CONFLICT_CODES = {
  ADDRESS_CAPACITY: "RESIDENT_ADDRESS_CAPACITY",
  SAME_PERSON: "RESIDENT_DUPLICATE_NAME",
  EMAIL_EXISTS: "RESIDENT_EMAIL_EXISTS",
} as const;

export class ResidentIdentityConflictError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ResidentIdentityConflictError";
    this.code = code;
  }
}

export interface ResidentIdentityCandidate {
  firstName: string;
  lastName: string;
  address: string | null | undefined;
  email?: string | null;
  phone?: string | null;
  role?: string;
  residentId?: number;
}

type DbExecutor = {
  select: typeof db.select;
  execute: typeof db.execute;
};

export async function acquireResidentIdentityLocks(
  tx: Pick<DbExecutor, "execute">,
  candidates: Pick<ResidentIdentityCandidate, "address" | "email" | "phone">[],
): Promise<void> {
  const lockKeys = [...new Set(candidates.flatMap((candidate) => {
    const address = normalizeResidentAddress(candidate.address);
    const email = candidate.email?.trim().toLocaleLowerCase() ?? "";
    const phone = normalizeResidentPhone(candidate.phone);
    return [address && `address:${address}`, email && `email:${email}`, phone && `phone:${phone}`].filter(Boolean) as string[];
  }))].sort();
  if (lockKeys.length > 0) {
    // Lock in deterministic order with one round trip; large controller
    // inventories can otherwise require tens of thousands of SQL calls.
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(hashtextextended(lock_key, 0))
      FROM unnest(${sql.param(lockKeys)}::text[]) AS lock_key
      ORDER BY lock_key
    `);
  }
}

function normalizeIdentityText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function normalizeResidentAddress(address: string | null | undefined): string {
  return normalizeIdentityText(address);
}

export function normalizeResidentName(firstName: string | null | undefined, lastName: string | null | undefined): string {
  return `${firstName ?? ""} ${lastName ?? ""}`.trim().toLowerCase().replace(/\s+/g, " ");
}

export function normalizeResidentPhone(value: string | null | undefined): string {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

/** Names alone are never identity evidence; empty contact values never match. */
export function matchesResidentIdentity(a: ResidentIdentityCandidate, b: ResidentIdentityCandidate): boolean {
  const name = normalizeResidentName(a.firstName, a.lastName);
  if (!name || name !== normalizeResidentName(b.firstName, b.lastName)) return false;
  return [
    [a.email?.trim().toLowerCase() ?? "", b.email?.trim().toLowerCase() ?? ""],
    [normalizeResidentPhone(a.phone), normalizeResidentPhone(b.phone)],
    [normalizeResidentAddress(a.address), normalizeResidentAddress(b.address)],
  ].some(([left, right]) => !!left && left === right);
}

/**
 * Pair exceptions apply only to two persisted IDs, never an anonymous public
 * submission. The backend adapter must read its persistent disposition using
 * this transaction; lookup failures must propagate (fail closed).
 */
export type DistinctResidentLookup = (tx: DbExecutor, a: number, b: number) => Promise<boolean>;

function isCountedResident(candidate: ResidentIdentityCandidate): boolean {
  return (candidate.role ?? "resident") === "resident" && normalizeResidentAddress(candidate.address).length > 0;
}

/**
 * Checks the household limit and same-person rule while holding an advisory
 * transaction lock for every affected address. The lock makes two requests for
 * the same household serialize even when they arrive at the same time.
 */
export async function assertResidentIdentityAvailable(
  tx: DbExecutor,
  candidates: ResidentIdentityCandidate[],
  options: { excludeResidentId?: number; exceptionReason?: string; areDistinctResidents?: DistinctResidentLookup } = {},
): Promise<{ normalizedAddresses: string[]; exceptionUsed: boolean }> {
  const countedCandidates = candidates.filter(isCountedResident);
  const normalizedAddresses = [...new Set(
    countedCandidates
      .map((candidate) => normalizeResidentAddress(candidate.address))
      .filter(Boolean),
  )].sort();
  const normalizedEmails = [...new Set(
    candidates
      .map((candidate) => candidate.email?.trim().toLocaleLowerCase() ?? "")
      .filter(Boolean),
  )].sort();

  await acquireResidentIdentityLocks(tx, candidates);
  const persistedIds = [...new Set([
    ...candidates.map((candidate) => candidate.residentId),
    options.excludeResidentId,
  ].filter((id): id is number => id !== undefined))].sort((a, b) => a - b);
  for (const id of persistedIds) await assertResidentNotMergeLocked(tx, id);

  for (const normalizedEmail of normalizedEmails) {
    const emailConflictCondition = options.excludeResidentId === undefined
      ? sql`lower(${residentsTable.email}) = ${normalizedEmail}`
      : and(
          sql`lower(${residentsTable.email}) = ${normalizedEmail}`,
          sql`${residentsTable.id} <> ${options.excludeResidentId}`,
        );
    const existingEmail = await tx
      .select({ id: residentsTable.id })
      .from(residentsTable)
      .where(emailConflictCondition)
      .limit(1);
    if (existingEmail.length > 0) {
      throw new ResidentIdentityConflictError(
        RESIDENT_IDENTITY_CONFLICT_CODES.EMAIL_EXISTS,
        "An account with this email already exists. Please contact the HOA office.",
      );
    }
  }

  const duplicateIncomingEmail = normalizedEmails.length < candidates
    .map((candidate) => candidate.email?.trim().toLocaleLowerCase() ?? "")
    .filter(Boolean).length;
  if (duplicateIncomingEmail) {
    throw new ResidentIdentityConflictError(
      RESIDENT_IDENTITY_CONFLICT_CODES.EMAIL_EXISTS,
      "This registration uses the same email for more than one resident. Please contact the HOA office.",
    );
  }

  const existingResidents = await tx
    .select({
      id: residentsTable.id,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      address: residentsTable.address,
      unitNumber: residentsTable.unitNumber,
      email: residentsTable.email,
      phone: residentsTable.phone,
      role: residentsTable.role,
    })
    .from(residentsTable)
    .where(isNull(residentsTable.archivedAt));

  let exceptionUsed = false;
  for (const [index, candidate] of candidates.entries()) {
    const others = [
      ...existingResidents.filter((r) => r.id !== options.excludeResidentId)
        .map((r) => ({ ...r, residentId: r.id, address: r.unitNumber || r.address })),
      ...candidates.slice(index + 1),
    ];
    for (const other of others) {
      if (!matchesResidentIdentity(candidate, other)) continue;
      const candidateId = candidate.residentId ?? options.excludeResidentId;
      if (candidateId && other.residentId &&
          await (options.areDistinctResidents ?? areResidentsNotDuplicates)(tx, candidateId, other.residentId)) continue;
      if (options.exceptionReason?.trim()) { exceptionUsed = true; continue; }
      throw new ResidentIdentityConflictError(
        RESIDENT_IDENTITY_CONFLICT_CODES.SAME_PERSON,
        "An existing resident record may match these details. Please contact the HOA office for help with your existing record.",
      );
    }
  }

  const existingByAddress = new Map<string, typeof existingResidents>();
  for (const resident of existingResidents) {
    if (resident.role !== "resident") continue;
    const normalizedAddress = normalizeResidentAddress(resident.unitNumber || resident.address);
    if (!normalizedAddresses.includes(normalizedAddress)) continue;
    if (options.excludeResidentId !== undefined && resident.id === options.excludeResidentId) continue;
    const group = existingByAddress.get(normalizedAddress) ?? [];
    group.push(resident);
    existingByAddress.set(normalizedAddress, group);
  }

  const candidateByAddress = new Map<string, ResidentIdentityCandidate[]>();
  for (const candidate of countedCandidates) {
    const normalizedAddress = normalizeResidentAddress(candidate.address);
    const group = candidateByAddress.get(normalizedAddress) ?? [];
    group.push(candidate);
    candidateByAddress.set(normalizedAddress, group);
  }

  const exceptionReason = options.exceptionReason?.trim();

  for (const normalizedAddress of normalizedAddresses) {
    const existing = existingByAddress.get(normalizedAddress) ?? [];
    const incoming = candidateByAddress.get(normalizedAddress) ?? [];
    if (existing.length + incoming.length > 2 && !exceptionReason) {
      throw new ResidentIdentityConflictError(
        RESIDENT_IDENTITY_CONFLICT_CODES.ADDRESS_CAPACITY,
        "This address already has the maximum number of active resident profiles. Please contact the HOA office.",
      );
    }

    if (existing.length + incoming.length > 2 && exceptionReason) {
      exceptionUsed = true;
    }
  }

  return { normalizedAddresses, exceptionUsed };
}