import { createHash } from "node:crypto";
import type { UnifiUser } from "./unifi";
import { normalizeResidentName } from "./resident-identity";
import { identityEmail, identityPhone, identityEmails, identityPhones, plausibleLocalIdentity, resolveSyncIdentity, secondaryContactIsAnotherPerson, type SyncIdentityCandidate } from "./sync-identity";
import { resolveCredentialIdentity, sharedIdentityCredentials, type IdentityCredentials } from "./sync-credential-identity";
import { UnifiAccountConflictError } from "./unifi-account-conflict";

type Resident = SyncIdentityCandidate & { id: number; mergedInto?: number | null; archivedAt?: Date | null };
export interface CreationAttempt {
  residentId: number;
  fingerprint: string;
  identityKeys: string[];
  state: "pending" | "unknown" | "confirmed";
  unifiUserId: string | null;
}
export interface AllocationAdapter {
  credentials?: IdentityCredentials;
  localCredentials?: Map<number, IdentityCredentials>;
  storedId: string | null;
  owners: Map<string, number[]>;
  residents: Resident[];
  attempts: CreationAttempt[];
  getUser(id: string): Promise<UnifiUser>;
  /**
   * Temporarily skip name/contact duplicate checks (local profiles and the
   * full gate read) for unlinked residents. UniFi checks PINs at assignment.
   */
  skipIdentityScan?: boolean;
  searchUsers?(keyword: string): Promise<UnifiUser[]>;
  /** Complete inventory. `fresh` bypasses any per-run snapshot. */
  listUsersStrict(options?: { fresh?: boolean }): Promise<UnifiUser[]>;
  saveAttempt(attempt: CreationAttempt): Promise<void>;
  /** Atomic claim + mapping + confirmed journal, under the caller's site lock. */
  finalize(id: string, attempt?: CreationAttempt): Promise<void>;
  sync(id: string | null): Promise<string>;
}

const identityHash = (value: string) => createHash("sha256").update(value).digest("hex");

/** Hashed keys for a household partner's contacts stored on this profile. */
function householdPartnerKeys(resident: Resident): string[] {
  return [
    identityEmail(resident.secEmail) && `email:${identityEmail(resident.secEmail)}`,
    identityPhone(resident.secPhone) && `phone:${identityPhone(resident.secPhone)}`,
  ].filter(Boolean).map((key) => identityHash(key as string));
}

/**
 * `includeHouseholdPartner` reproduces keys recorded before household partner
 * contacts were excluded, so older creation records keep matching their owner.
 */
export function creationIdentity(resident: Resident, options: { includeHouseholdPartner?: boolean } = {}) {
  const includeSecondary = options.includeHouseholdPartner || !secondaryContactIsAnotherPerson(resident);
  const identityKeys = [
    `name:${normalizeResidentName(resident.firstName, resident.lastName)}`,
    identityEmail(resident.email) && `email:${identityEmail(resident.email)}`,
    identityPhone(resident.phone) && `phone:${identityPhone(resident.phone)}`,
    includeSecondary && identityEmail(resident.secEmail) && `email:${identityEmail(resident.secEmail)}`,
    includeSecondary && identityPhone(resident.secPhone) && `phone:${identityPhone(resident.secPhone)}`,
  ].filter(Boolean).map((key) => identityHash(key as string)).sort();
  return { identityKeys, fingerprint: identityHash(identityKeys.join("|")) };
}

/** Import must respect durable, not-yet-finalized POST reservations too. A
 * claim does not exist yet if creation succeeded but finalization failed.
 */
export function hasUnresolvedImportReservation(
  incoming: Resident,
  unifiUserId: string,
  resolvedResidentId: number | null,
  attempts: CreationAttempt[],
): boolean {
  const { identityKeys } = creationIdentity(incoming);
  return attempts.some((attempt) => {
    if (attempt.state === "confirmed") return false;
    if (attempt.residentId === resolvedResidentId) {
      return Boolean(attempt.unifiUserId && attempt.unifiUserId !== unifiUserId);
    }
    return attempt.unifiUserId === unifiUserId || attempt.identityKeys.some((key) => identityKeys.includes(key));
  });
}

/** Caller holds a cross-process SITE allocation lock throughout, including persist.
 * A durable pending intent is committed BEFORE POST, not in a rollbackable transaction.
 */
export async function allocateSyncIdentity(resident: Resident, adapter: AllocationAdapter): Promise<string> {
  const review = (reason: string): never => { throw new Error(`IDENTITY_REVIEW_REQUIRED: ${reason}; staff must review console account links before retrying.`); };
  const identity = creationIdentity(resident);
  const attempt = adapter.attempts.find((a) => a.residentId === resident.id);
  const storedId = adapter.storedId ?? attempt?.unifiUserId ?? null;
  if (adapter.storedId && attempt?.unifiUserId && adapter.storedId !== attempt.unifiUserId) {
    return review("The stored account conflicts with its creation history");
  }
  const legacyFingerprint = creationIdentity(resident, { includeHouseholdPartner: true }).fingerprint;
  if (attempt && attempt.fingerprint !== identity.fingerprint && attempt.fingerprint !== legacyFingerprint && !adapter.storedId) {
    return review("An earlier creation attempt used different identity details");
  }
  const isReviewedMergeHistory = (a: CreationAttempt) => {
    // Keep original creation provenance on the archived source; exempt it only
    // for the verified account now exclusively claimed by its merge survivor.
    if (!storedId || a.unifiUserId !== storedId || a.state !== "confirmed" ||
        adapter.owners.get(storedId)?.length !== 1 || adapter.owners.get(storedId)?.[0] !== resident.id) return false;
    const visited = new Set<number>();
    let source = adapter.residents.find((r) => r.id === a.residentId);
    while (source?.archivedAt && source.mergedInto && !visited.has(source.id)) {
      visited.add(source.id);
      if (source.mergedInto === resident.id) return true;
      source = adapter.residents.find((r) => r.id === source!.mergedInto);
    }
    return false;
  };
  // Older records of a household-registered profile may include its partner's
  // contacts; those keys identify the partner, not the record's owner.
  const partnerKeysOf = (residentId: number) => {
    const owner = adapter.residents.find((r) => r.id === residentId);
    return owner && secondaryContactIsAnotherPerson(owner) ? householdPartnerKeys(owner) : [];
  };
  if (adapter.attempts.some((a) => (!adapter.skipIdentityScan || a.state !== "confirmed" || a.fingerprint === identity.fingerprint || a.unifiUserId === storedId) && a.residentId !== resident.id && !isReviewedMergeHistory(a) &&
    a.identityKeys.some((key) => identity.identityKeys.includes(key) && !partnerKeysOf(a.residentId).includes(key)))) {
    return review("Another profile has a creation record for overlapping identity details");
  }
  const readUnlinkedInventory = async (fresh = false) => {
    // Local-only checks first: they need no console data, and a blocked
    // resident should not cost a full gate inventory scan.
    if (!adapter.skipIdentityScan && adapter.residents.some((other) => other.id !== resident.id && plausibleLocalIdentity(resident, other))) {
      return review("Another local profile shares this name or contact information");
    }
    if (adapter.credentials) {
      // Portal PIN uniqueness is enforced at save. A historical local PIN
      // collision does not establish who has that PIN on the target gate.
      const expected = adapter.skipIdentityScan ? { ...adapter.credentials, pins: [] } : adapter.credentials;
      for (const [id, credentials] of adapter.localCredentials ?? []) {
        if (id !== resident.id && sharedIdentityCredentials(expected, credentials)) {
          return review(adapter.skipIdentityScan ? "Another local profile shares plate or NFC ownership" : "Another local profile shares plate, PIN or NFC ownership");
        }
      }
    }
    if (adapter.skipIdentityScan && !fresh) return [];
    return adapter.listUsersStrict({ fresh });
  };
  const resolveUnlinked = (users: UnifiUser[]) => adapter.credentials
    ? resolveCredentialIdentity(resident, adapter.credentials, users, adapter.owners)
    : resolveSyncIdentity(resident, null, users, adapter.owners);
  const retryCreation = adapter.skipIdentityScan && attempt && attempt.state !== "confirmed" && !storedId;
  // Search only on recovery. The gate enforces uniqueness of the email sent
  // on creation. Phone-only identities need a fresh complete read instead.
  const recover = async () => {
    const email = identityEmails(resident)[0];
    if (!adapter.skipIdentityScan || !email || !adapter.searchUsers) {
      return resolveUnlinked(await readUnlinkedInventory(true));
    }
    const name = normalizeResidentName(resident.firstName, resident.lastName);
    const ids = new Set<string>();
    for (const keyword of [email, name].filter(Boolean)) {
      for (const hit of await adapter.searchUsers(keyword)) {
        if (typeof hit?.id !== "string" || !hit.id.trim()) return review("Invalid gate search result");
        ids.add(hit.id);
      }
    }
    const candidates: UnifiUser[] = [];
    for (const id of ids) {
      const user = await adapter.getUser(id);
      if (!user || user.id !== id) return review("Invalid gate account read");
      const sameEmail = [identityEmail(user.user_email), identityEmail(user.email)].includes(email);
      const sameName = Boolean(name && name === normalizeResidentName(user.first_name, user.last_name));
      const samePhone = identityPhones(resident).includes(identityPhone(user.phone));
      if (!sameEmail && !samePhone) continue; // A name alone never authorizes an update.
      if (!sameEmail || !(sameName || samePhone)) return review("Gate contact details could not be corroborated");
      candidates.push(user);
    }
    return resolveUnlinked(candidates);
  };
  let inventory: UnifiUser[];
  if (storedId) {
    // Ownership is checked before even updating the remote profile.
    const owners = adapter.owners.get(storedId) ?? [];
    if (owners.some((id) => id !== resident.id)) return review("Console account is owned by another profile");
    try {
      const exact = await adapter.getUser(storedId);
      if (!exact || exact.id !== storedId) return review("Exact console user read was malformed");
      inventory = [exact];
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("CODE_USER_ACCOUNT_NOT_EXIST")) throw error;
      await adapter.listUsersStrict(); // Must be complete even for disappeared links.
      return review("Previously linked console account is missing; automatic recreation is disabled");
    }
    // A journal's confirmed ID is authoritative recovery evidence, but still
    // requires exact existence and an exclusive claim before any credentials.
    if (!adapter.storedId && attempt?.unifiUserId) adapter.owners.set(storedId, [resident.id]);
  } else {
    inventory = await readUnlinkedInventory();
  }
  let resolvedId = retryCreation ? await recover() : !storedId
    ? resolveUnlinked(inventory)
    : resolveSyncIdentity(resident, storedId, inventory, adapter.owners);
  let finalAttempt = attempt;
  if (!resolvedId) {
    if (attempt && !retryCreation) return review("An earlier creation outcome is unknown and no unique console match was found; no second account was created");
    if (!identityEmails(resident).length && !identityPhones(resident).length) {
      throw new Error("NEW_ACCOUNT_REVIEW_REQUIRED: Add a verified unique email or phone and review the console before creating a new account.");
    }
    const pending: CreationAttempt = { ...identity, residentId: resident.id, state: "pending", unifiUserId: null };
    finalAttempt = pending;
    await adapter.saveAttempt(pending);
    try {
      resolvedId = await adapter.sync(null);
      if (!resolvedId?.trim()) throw new Error("Console creation returned no valid identity");
      // Retain the returned ID durably while still pending. Confirmation,
      // exclusive claim, and local mapping then commit in one transaction.
      finalAttempt = { ...pending, unifiUserId: resolvedId };
      await adapter.saveAttempt(finalAttempt);
    } catch (error) {
      // Never delete a pending intent, even when recording 'unknown' fails.
      // A failed acknowledgement of saveAttempt may still have committed. Do
      // not overwrite a returned remote ID with null on the recovery write.
      await adapter.saveAttempt({ ...(finalAttempt ?? pending), state: "unknown" }).catch(() => undefined);
      if (error instanceof UnifiAccountConflictError) {
        // Never issue a second create in the same sync.
        const recoveredId = await recover();
        if (!recoveredId) return review("Console reports an existing account but no unique corroborated identity was found");
        const exact = await adapter.getUser(recoveredId);
        if (!exact || exact.id !== recoveredId || resolveUnlinked([exact]) !== recoveredId) {
          return review("Existing account identity could not be confirmed by exact read-back");
        }
        await adapter.finalize(recoveredId, { ...pending, state: "confirmed", unifiUserId: recoveredId });
        await adapter.sync(recoveredId);
        return recoveredId;
      }
      if (adapter.skipIdentityScan) throw new Error("Console creation outcome is uncertain. Retry sync to check this gate before trying creation again.");
      throw new Error("IDENTITY_REVIEW_REQUIRED: Console creation outcome is uncertain. Retry can reconcile a uniquely matching account, but will not create another; staff must review unresolved attempts.");
    }
  } else {
    await adapter.finalize(resolvedId, attempt ? { ...attempt, state: "confirmed", unifiUserId: resolvedId } : undefined);
    await adapter.sync(resolvedId); // update only; missing-user errors cannot create
    return resolvedId;
  }
  await adapter.finalize(resolvedId, finalAttempt ? { ...finalAttempt, state: "confirmed", unifiUserId: resolvedId } : undefined);
  return resolvedId;
}