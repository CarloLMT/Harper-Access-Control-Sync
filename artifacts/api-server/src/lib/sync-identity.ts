import type { UnifiUser } from "./unifi";
import { normalizeResidentName, normalizeResidentPhone, type ResidentIdentityCandidate } from "./resident-identity";

export type SyncIdentityCandidate = ResidentIdentityCandidate & {
  secEmail?: string | null;
  secPhone?: string | null;
  secFirstName?: string | null;
  secLastName?: string | null;
};

/**
 * Household registrations store a second, differently named person in the
 * sec* fields (who also gets their own profile). Their contacts are not this
 * person's identity, so they must never authorize, block, or link an account.
 * Without a distinct secondary name, sec* contacts remain this person's own.
 */
export function secondaryContactIsAnotherPerson(person: SyncIdentityCandidate): boolean {
  const secFirst = (person.secFirstName ?? "").trim();
  if (!secFirst) return false;
  const secLast = (person.secLastName ?? "").trim() || person.lastName;
  return normalizeResidentName(secFirst, secLast) !== normalizeResidentName(person.firstName, person.lastName);
}
export const identityEmails = (person: SyncIdentityCandidate) =>
  [...new Set([identityEmail(person.email),
    secondaryContactIsAnotherPerson(person) ? "" : identityEmail(person.secEmail)].filter(Boolean))];
export const identityPhones = (person: SyncIdentityCandidate) =>
  [...new Set([identityPhone(person.phone),
    secondaryContactIsAnotherPerson(person) ? "" : identityPhone(person.secPhone)].filter(Boolean))];

/** Write the same usable contacts that authorized allocation, including when
 * only a secondary contact is present. Never write a placeholder primary over it.
 */
export function syncIdentityContacts(person: SyncIdentityCandidate) {
  return { email: identityEmails(person)[0] ?? "", phone: identityPhones(person)[0] ?? "" };
}

export function identityEmail(value: string | null | undefined): string {
  const email = (value ?? "").trim().toLowerCase();
  const blockedDomains = ["email.com", "example.com", "test.com", "example.org", "example.net", "placeholder.local"];
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !blockedDomains.includes(email.split("@")[1]!) ? email : "";
}

export function identityPhone(value: string | null | undefined): string {
  const phone = normalizeResidentPhone(value);
  return phone.length >= 7 && phone.length <= 15 ? phone : "";
}

export function plausibleLocalIdentity(a: SyncIdentityCandidate, b: SyncIdentityCandidate): boolean {
  const name = normalizeResidentName(a.firstName, a.lastName);
  return Boolean((name && name === normalizeResidentName(b.firstName, b.lastName)) ||
    identityEmails(a).some((email) => identityEmails(b).includes(email)) ||
    identityPhones(a).some((phone) => identityPhones(b).includes(phone)));
}

/**
 * Call only with a complete strict inventory and ALL local account owners,
 * including archived residents. A same-name account without corroboration must
 * go to review, not create a second user or steal the first one's credentials.
 */
export function resolveSyncIdentity(
  resident: SyncIdentityCandidate & { id: number },
  storedId: string | null,
  users: UnifiUser[],
  owners: Map<string, number[]>,
): string | null {
  const review = () => { throw new Error("IDENTITY_REVIEW_REQUIRED: Existing console identity is ambiguous; staff must review account links before sync."); };
  if (storedId && users.some((u) => u.id === storedId)) {
    const assigned = owners.get(storedId) ?? [];
    if (assigned.length !== 1 || assigned[0] !== resident.id) return review();
    return storedId;
  }
  // A deleted formerly-linked account is never permission to recreate.
  if (storedId) return review();
  const name = normalizeResidentName(resident.firstName, resident.lastName);
  const localEmails = identityEmails(resident);
  const localPhones = identityPhones(resident);
  const emails = (u: UnifiUser) => [identityEmail(u.user_email), identityEmail(u.email)].filter(Boolean);
  const candidates = users.filter((u) =>
    (name && normalizeResidentName(u.first_name, u.last_name) === name) ||
    localEmails.some((email) => emails(u).includes(email)) ||
    localPhones.includes(identityPhone(u.phone)));
  if (candidates.length === 0) return null;
  if (candidates.length !== 1) return review();
  const user = candidates[0]!;
  if ((owners.get(user.id) ?? []).some((id) => id !== resident.id)) return review();
  // No verified resident-ID namespace exists for employee_number on this
  // firmware. Never interpret a numeric employee number as our database ID.
  const remoteEmails = emails(user);
  const remotePhone = identityPhone(user.phone);
  const email = localEmails.find((value) => remoteEmails.includes(value));
  const phone = localPhones.find((value) => value === remotePhone);
  // Employee numbers are unrelated HR metadata, not our Resident ID namespace.
  // They neither authorize a link nor veto independently corroborated identity.
  if (user.employee_number?.trim() && !(email && remoteEmails.includes(email) &&
    ((name && name === normalizeResidentName(user.first_name, user.last_name)) || (phone && phone === remotePhone)))) return review();
  if (!(email && remoteEmails.includes(email)) && !(phone && phone === remotePhone)) return review();
  if (localEmails.length && remoteEmails.length && !email) return review();
  if (localPhones.length && remotePhone && !phone) return review();
  return user.id;
}