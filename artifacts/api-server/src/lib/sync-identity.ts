import type { UnifiUser } from "./unifi";
import { normalizeResidentName, normalizeResidentPhone, type ResidentIdentityCandidate } from "./resident-identity";

export function identityEmail(value: string | null | undefined): string {
  const email = (value ?? "").trim().toLowerCase();
  const blockedDomains = ["email.com", "example.com", "test.com", "example.org", "example.net", "placeholder.local"];
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !blockedDomains.includes(email.split("@")[1]!) ? email : "";
}

export function identityPhone(value: string | null | undefined): string {
  const phone = normalizeResidentPhone(value);
  return phone.length >= 7 && phone.length <= 15 ? phone : "";
}

export function plausibleLocalIdentity(a: ResidentIdentityCandidate, b: ResidentIdentityCandidate): boolean {
  const name = normalizeResidentName(a.firstName, a.lastName);
  const email = identityEmail(a.email);
  const phone = identityPhone(a.phone);
  return Boolean((name && name === normalizeResidentName(b.firstName, b.lastName)) ||
    (email && email === identityEmail(b.email)) || (phone && phone === identityPhone(b.phone)));
}

/**
 * Call only with a complete strict inventory and ALL local account owners,
 * including archived residents. A same-name account without corroboration must
 * go to review, not create a second user or steal the first one's credentials.
 */
export function resolveSyncIdentity(
  resident: ResidentIdentityCandidate & { id: number },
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
  const email = identityEmail(resident.email);
  const phone = identityPhone(resident.phone);
  const emails = (u: UnifiUser) => [identityEmail(u.user_email), identityEmail(u.email)].filter(Boolean);
  const candidates = users.filter((u) =>
    (name && normalizeResidentName(u.first_name, u.last_name) === name) ||
    (email && emails(u).includes(email)) ||
    (phone && identityPhone(u.phone) === phone));
  if (candidates.length === 0) return null;
  if (candidates.length !== 1) return review();
  const user = candidates[0]!;
  if ((owners.get(user.id) ?? []).some((id) => id !== resident.id)) return review();
  // No verified resident-ID namespace exists for employee_number on this
  // firmware. Never interpret a numeric employee number as our database ID.
  const remoteEmails = emails(user);
  const remotePhone = identityPhone(user.phone);
  // Employee numbers are unrelated HR metadata, not our Resident ID namespace.
  // They neither authorize a link nor veto independently corroborated identity.
  if (user.employee_number?.trim() && !(email && remoteEmails.includes(email) &&
    ((name && name === normalizeResidentName(user.first_name, user.last_name)) || (phone && phone === remotePhone)))) return review();
  if (!(email && remoteEmails.includes(email)) && !(phone && phone === remotePhone)) return review();
  if (email && remoteEmails.length && !remoteEmails.includes(email)) return review();
  if (phone && remotePhone && phone !== remotePhone) return review();
  return user.id;
}