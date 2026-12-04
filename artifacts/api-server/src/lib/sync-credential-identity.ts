import type { UnifiUser } from "./unifi";
import { normalizeResidentName } from "./resident-identity";
import { identityEmail, identityPhone, identityEmails, identityPhones, resolveSyncIdentity, type SyncIdentityCandidate } from "./sync-identity";

export interface IdentityCredentials {
  plates: string[];
  pins: string[];
  nfc: string[];
}
// Mirrors the database plate normalization without importing a database client.
export const identityPlate = (value: string) => {
  const upper = value.trim().toUpperCase();
  const prefix = upper.match(/^TX(?:\s*-\s*|\s+)(.+)$/);
  const plate = (prefix?.[1]?.trim() || upper).replace(/[\s-]+/g, "");
  return /^[A-Z0-9]+$/.test(plate) ? plate : "";
};
const plainPin = (value: unknown): value is string => typeof value === "string" && /^\d{4,8}$/.test(value);
const cardKey = (value: string) => value.toLocaleLowerCase("en-US");

function credentialInventory(user: UnifiUser) {
  const plates: string[] = [];
  let plateComplete = Array.isArray(user.license_plates);
  if (Array.isArray(user.license_plates)) for (const entry of user.license_plates) {
    if (typeof entry === "string" && identityPlate(entry)) plates.push(identityPlate(entry));
    else if (entry && typeof entry === "object" && typeof entry.credential === "string" &&
      identityPlate(entry.credential) && entry.credential_type === "license" && ["active", "deactivate"].includes(entry.credential_status)) {
      // Inactive credentials still reserve ownership; never create around them.
      plates.push(identityPlate(entry.credential));
    } else plateComplete = false;
  }
  const pin = user.pin_code?.token;
  const pinComplete = user.pin_code === null || plainPin(pin);
  const nfc: string[] = [];
  let nfcComplete = Array.isArray(user.nfc_cards);
  if (Array.isArray(user.nfc_cards)) for (const card of user.nfc_cards) {
    if (card && typeof card.token === "string" && card.token.length) nfc.push(cardKey(card.token));
    else nfcComplete = false;
  }
  return { plates, pins: plainPin(pin) ? [pin] : [], nfc, plateComplete, pinComplete, nfcComplete };
}

/** Only the already-supported exact-user GET is used. Never invent credential APIs.
 * Sequential reads bound controller load. Snapshot never survives the site lock.
 */
class OpaqueCredentialInventoryError extends Error {
  constructor() {
    super("NEW_ACCOUNT_REVIEW_REQUIRED: Console plate, PIN or NFC inventory is incomplete or opaque; masked/hashed PINs cannot verify identity. Review ownership before linking or creating.");
  }
}

export async function discoverIdentityCredentials(
  users: UnifiUser[], expected: IdentityCredentials, getUser: (id: string) => Promise<UnifiUser>,
): Promise<UnifiUser[]> {
  const result: UnifiUser[] = [];
  let detailReads = 0;
  for (const user of users) {
    const inventory = credentialInventory(user);
    if ((expected.plates.length && !inventory.plateComplete) ||
      (expected.pins.length && !inventory.pinComplete) || (expected.nfc.length && !inventory.nfcComplete)) {
      try {
        // At most one in flight and at most ten detail reads per second.
        if (detailReads++) await new Promise((resolve) => setTimeout(resolve, 100));
        const detail = await getUser(user.id);
        if (!detail || detail.id !== user.id) throw new Error("Wrong identity");
        // Detail is authoritative: never carry a stale list credential forward.
        const merged = {
          ...user, ...detail,
          license_plates: detail.license_plates,
          pin_code: detail.pin_code,
          nfc_cards: detail.nfc_cards,
        };
        result.push(merged);
        const detailInventory = credentialInventory(merged);
        if ((expected.plates.length && !detailInventory.plateComplete) ||
          (expected.pins.length && !detailInventory.pinComplete) || (expected.nfc.length && !detailInventory.nfcComplete)) {
          // One opaque record already guarantees review in resolveCredentialIdentity;
          // stop now instead of reading every remaining user first.
          throw new OpaqueCredentialInventoryError();
        }
      } catch (error) {
        if (error instanceof OpaqueCredentialInventoryError) throw error;
        throw new Error("NEW_ACCOUNT_REVIEW_REQUIRED: Console credential detail is unavailable; review plate, PIN and NFC ownership before linking or creating.");
      }
    } else result.push(user);
  }
  return result;
}

export function sharedIdentityCredentials(a: IdentityCredentials, b: IdentityCredentials): boolean {
  return a.plates.some((v) => Boolean(identityPlate(v)) && b.plates.map(identityPlate).includes(identityPlate(v))) ||
    a.pins.some((v) => b.pins.includes(v)) ||
    a.nfc.some((v) => b.nfc.map(cardKey).includes(cardKey(v)));
}

export function resolveCredentialIdentity(
  resident: SyncIdentityCandidate & { id: number }, expected: IdentityCredentials,
  users: UnifiUser[], owners: Map<string, number[]>,
): string | null {
  const candidates: { user: UnifiUser; signals: string[]; credentials: number }[] = [];
  let incomplete = false;
  const name = normalizeResidentName(resident.firstName, resident.lastName);
  const emails = identityEmails(resident);
  const phones = identityPhones(resident);
  for (const user of users) {
    const inv = credentialInventory(user);
    incomplete ||= Boolean((expected.plates.length && !inv.plateComplete) ||
      (expected.pins.length && !inv.pinComplete) || (expected.nfc.length && !inv.nfcComplete));
    const signals: string[] = [];
    if (expected.plates.some((v) => Boolean(identityPlate(v)) && inv.plates.includes(identityPlate(v)))) signals.push("plate");
    if (expected.pins.some((v) => plainPin(v) && inv.pins.includes(v))) signals.push("PIN");
    if (expected.nfc.some((v) => inv.nfc.includes(cardKey(v)))) signals.push("NFC");
    const credentials = signals.length;
    if (name && name === normalizeResidentName(user.first_name, user.last_name)) signals.push("name");
    if (emails.some((email) => [identityEmail(user.email), identityEmail(user.user_email)].includes(email))) signals.push("email");
    if (phones.includes(identityPhone(user.phone))) signals.push("phone");
    if (signals.length) candidates.push({ user, signals, credentials });
  }
  const review = (): never => {
    const types = [...new Set(candidates.flatMap((c) => c.signals))].join(", ");
    throw new Error(`IDENTITY_REVIEW_REQUIRED: Conflicting, shared or uncorroborated console evidence (${types || "identity"}); review account ownership.`);
  };
  if (candidates.length > 1) return review();
  const candidate = candidates[0];
  if (candidate && (owners.get(candidate.user.id) ?? []).some((id) => id !== resident.id)) return review();
  // Unknown fields can conceal conflicting ownership even when another field matches.
  if (incomplete) throw new Error("NEW_ACCOUNT_REVIEW_REQUIRED: Console plate, PIN or NFC inventory is incomplete or opaque; masked/hashed PINs cannot verify identity. Review ownership before linking or creating.");
  if (!candidate) return null;
  if (candidate.credentials) {
    const remoteEmails = [identityEmail(candidate.user.email), identityEmail(candidate.user.user_email)].filter(Boolean);
    const remotePhone = identityPhone(candidate.user.phone);
    // A credential plus name must not override contradictory contact evidence.
    if (emails.length && remoteEmails.length && !emails.some((email) => remoteEmails.includes(email))) return review();
    if (phones.length && remotePhone && !phones.includes(remotePhone)) return review();
    if (candidate.signals.length < 2) return review();
    return candidate.user.id;
  }
  return resolveSyncIdentity(resident, null, users, owners);
}