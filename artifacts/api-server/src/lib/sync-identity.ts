import type { UnifiUser } from "./unifi";
import { matchesResidentIdentity, normalizeResidentName, type ResidentIdentityCandidate } from "./resident-identity";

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
  const name = normalizeResidentName(resident.firstName, resident.lastName);
  const candidates = users.filter((u) => name && normalizeResidentName(u.first_name, u.last_name) === name);
  if (candidates.length === 0) return null;
  if (storedId || candidates.length !== 1) return review();
  const user = candidates[0]!;
  if ((owners.get(user.id) ?? []).some((id) => id !== resident.id)) return review();
  const identity = { firstName: user.first_name, lastName: user.last_name, address: null, phone: user.phone };
  if (!matchesResidentIdentity(resident, { ...identity, email: user.user_email }) &&
      !matchesResidentIdentity(resident, { ...identity, email: user.email })) return review();
  return user.id;
}