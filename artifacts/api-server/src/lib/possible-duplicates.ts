import { db, possibleDuplicatesTable, type PossibleDuplicateMatch } from "@workspace/db";
import { buildUnifiDisplayName, type UnifiUser } from "./unifi";
import { normalizeResidentName, normalizeResidentPhone } from "./resident-identity";
import { identityEmails, identityPhones, type SyncIdentityCandidate } from "./sync-identity";

type Person = SyncIdentityCandidate & { id: number; archivedAt?: Date | null; mergedInto?: number | null };

const norm = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, " ") : "");

/**
 * Cheap stand-in for the paused full-gate duplicate check: two gate searches
 * (name, email; about 1 s each) plus an in-memory portal comparison. Search
 * results are keyword matches, so each hit is re-checked for an exact name,
 * email or phone match before it is reported.
 */
export async function findPossibleDuplicates(
  resident: Person,
  localResidents: Person[],
  searchGate: ((keyword: string) => Promise<UnifiUser[]>) | null,
  excludeUnifiUserId?: string | null,
): Promise<{ matches: PossibleDuplicateMatch[]; checkError: string | null }> {
  const matches: PossibleDuplicateMatch[] = [];
  const name = normalizeResidentName(resident.firstName, resident.lastName);
  const emails = identityEmails(resident);
  const phones = identityPhones(resident);

  for (const other of localResidents) {
    if (other.id === resident.id || other.mergedInto) continue;
    const on: PossibleDuplicateMatch["matchedOn"] = [];
    if (name && name === normalizeResidentName(other.firstName, other.lastName)) on.push("name");
    if (identityEmails(other).some((e) => emails.includes(e))) on.push("email");
    if (identityPhones(other).some((p) => phones.includes(p))) on.push("phone");
    if (on.length) {
      matches.push({
        source: "portal", residentId: other.id, matchedOn: on,
        name: `${other.firstName} ${other.lastName}${other.archivedAt ? " (archived)" : ""}`,
      });
    }
  }

  let checkError: string | null = null;
  if (searchGate) {
    const keywords = [...new Set([buildUnifiDisplayName(resident.firstName, resident.lastName), ...emails].filter((k) => k.trim()))];
    const seen = new Map<string, UnifiUser>();
    for (const keyword of keywords) {
      try {
        for (const user of await searchGate(keyword)) if (user?.id) seen.set(user.id, user);
      } catch (err) {
        checkError = `Gate search failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    for (const user of seen.values()) {
      if (user.id === excludeUnifiUserId) continue;
      const names = [norm(user.first_name), norm(`${user.first_name ?? ""} ${user.last_name ?? ""}`), norm(user.full_name)];
      const on: PossibleDuplicateMatch["matchedOn"] = [];
      if (name && names.includes(name)) on.push("name");
      if ([user.user_email, user.email].some((e) => emails.includes(norm(e)))) on.push("email");
      const phone = normalizeResidentPhone(typeof user.phone === "string" ? user.phone : "");
      if (phone && phones.includes(phone)) on.push("phone");
      if (on.length) {
        matches.push({ source: "gate", unifiUserId: user.id, matchedOn: on, name: user.full_name || `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim() });
      }
    }
  }
  return { matches, checkError };
}

/** Records a possible duplicate. Never throws: logging must not affect a sync. */
export async function logPossibleDuplicates(entry: {
  residentId: number; residentName: string; siteId: number; siteName: string;
  unifiUserId: string | null; matches: PossibleDuplicateMatch[]; checkError: string | null;
}): Promise<void> {
  if (!entry.matches.length && !entry.checkError) return;
  await db.insert(possibleDuplicatesTable).values(entry);
}
