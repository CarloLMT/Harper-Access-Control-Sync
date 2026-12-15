import { findGateContacts, contactEvidence } from "./gate-link-review";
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
  omittedEmailHash?: string | null;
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
  sync(id: string | null, omitEmail?: boolean): Promise<string>;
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
  const email = identityEmails(resident)[0];
  const emailHash = email ? identityHash(email) : null;
  const omitSavedEmail = !!emailHash && attempt?.omittedEmailHash === emailHash;
  let sharedEmail = false;
  const recover = async () => {
    if (!adapter.skipIdentityScan || !email || !adapter.searchUsers) {
      return resolveUnlinked(await readUnlinkedInventory(true));
    }
    const candidates = await findGateContacts(resident, {
      searchUsers: adapter.searchUsers, getUser: (id) => adapter.getUser(id),
    }, true);
    const matching: UnifiUser[] = [];
    for (const user of candidates) {
      const { sameEmail, samePhone, sameName } = contactEvidence(resident, user);
      if (!sameName) {
        // Shared family contacts are not permission to update someone else's
        // account. Never treat absent names as evidence of different people.
        const remoteName = normalizeResidentName(user.first_name, user.last_name);
        if (!remoteName || !normalizeResidentName(resident.firstName, resident.lastName)) {
          return review("Gate contact details are missing a name");
        }
        if (sameEmail) sharedEmail = true;
        continue;
      }
      if (!sameEmail && !samePhone) return review("Gate contact details could not be verified by name alone");
      matching.push(user);
    }
    if (omitSavedEmail && !matching.length) {
      // The fallback has no unique email to protect against replay after a
      // lost acknowledgement. A partial keyword result cannot prove absence.
      return review("An earlier creation outcome is uncertain for a shared email");
    }
    return resolveUnlinked(matching);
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
    const create = async (omitEmail: boolean) => {
      const pending: CreationAttempt = {
        ...identity, residentId: resident.id, state: "pending", unifiUserId: null,
        omittedEmailHash: omitEmail ? emailHash : null,
      };
      await adapter.saveAttempt(pending);
      let returned: CreationAttempt = pending;
      try {
        const id = await adapter.sync(null, omitEmail);
        if (!id?.trim()) throw new Error("Console creation returned no valid identity");
        returned = { ...pending, unifiUserId: id };
        await adapter.saveAttempt(returned);
        finalAttempt = returned;
        return id;
      } catch (error) {
        await adapter.saveAttempt({ ...returned, state: "unknown" }).catch(() => undefined);
        if (error instanceof UnifiAccountConflictError && !returned.unifiUserId) throw error;
        if (adapter.skipIdentityScan) throw new Error("Console creation outcome is uncertain. Retry sync to check this gate before trying creation again.");
        throw new Error("IDENTITY_REVIEW_REQUIRED: Console creation outcome is uncertain. Retry can reconcile a uniquely matching account, but will not create another; staff must review unresolved attempts.");
      }
    };
    try {
      resolvedId = await create(false);
    } catch (error) {
      if (!(error instanceof UnifiAccountConflictError)) throw error;
      // Only CODE_ADMIN_EMAIL_EXIST proves the first POST was rejected.
      // Recheck the live account before changing the payload, never on timeout.
      sharedEmail = false;
      const recoveredId = await recover();
      if (recoveredId) {
        const exact = await adapter.getUser(recoveredId);
        if (!exact || exact.id !== recoveredId || resolveUnlinked([exact]) !== recoveredId ||
          (adapter.skipIdentityScan && adapter.searchUsers && email && !contactEvidence(resident, exact).sameName)) {
          return review("Existing account identity could not be confirmed by exact read-back");
        }
        await adapter.finalize(recoveredId, { ...identity, residentId: resident.id, state: "confirmed", unifiUserId: recoveredId });
        await adapter.sync(recoveredId);
        return recoveredId;
      }
      if (!sharedEmail) return review("Console reports an existing account but no unique corroborated identity was found");
      resolvedId = await create(true);
    }
  } else {
    await adapter.finalize(resolvedId, attempt ? { ...attempt, state: "confirmed", unifiUserId: resolvedId } : undefined);
    await adapter.sync(resolvedId, omitSavedEmail); // update only; missing-user errors cannot create
    return resolvedId;
  }
  await adapter.finalize(resolvedId, finalAttempt ? { ...finalAttempt, state: "confirmed", unifiUserId: resolvedId } : undefined);
  return resolvedId;
}