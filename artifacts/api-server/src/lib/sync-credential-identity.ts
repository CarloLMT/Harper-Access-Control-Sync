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
  if (Array.isArray(user.license_plates)) for (const entry of user.license_plates) {
    if (typeof entry === "string" && identityPlate(entry)) plates.push(identityPlate(entry));
    else if (entry && typeof entry === "object" && typeof entry.credential === "string" &&
      identityPlate(entry.credential) && entry.credential_type === "license" && ["active", "deactivate"].includes(entry.credential_status)) {
      // Inactive credentials still reserve ownership; never create around them.
      plates.push(identityPlate(entry.credential));
    }
  }
  const pin = user.pin_code?.token;
  const nfc: string[] = [];
  if (Array.isArray(user.nfc_cards)) for (const card of user.nfc_cards) {
    if (card && typeof card.token === "string" && card.token.length) nfc.push(cardKey(card.token));
  }
  return { plates, pins: plainPin(pin) ? [pin] : [], nfc };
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
  // Other console accounts' credentials are often unreadable: both gates
  // return salted PIN hashes and omit the plate field for users without plates.
  // Unreadable credentials are simply not matching evidence. They cannot be
  // taken over either: the console rejects a duplicate PIN, plate or card on
  // assignment and the sync reports that as a failure.
  const candidates: { user: UnifiUser; signals: string[]; credentials: number }[] = [];
  const name = normalizeResidentName(resident.firstName, resident.lastName);
  const emails = identityEmails(resident);
  const phones = identityPhones(resident);
  for (const user of users) {
    const inv = credentialInventory(user);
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