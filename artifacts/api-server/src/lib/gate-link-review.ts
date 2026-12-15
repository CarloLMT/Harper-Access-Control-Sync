import { createHash } from "node:crypto";
import type { UnifiUser } from "./unifi";
import { normalizeResidentName } from "./resident-identity";
import {
  identityEmail,
  identityPhone,
  syncIdentityContacts,
  type SyncIdentityCandidate,
} from "./sync-identity";

type Person = SyncIdentityCandidate & { id: number };
type Reader = {
  searchUsers(keyword: string): Promise<UnifiUser[]>;
  getUser(id: string): Promise<UnifiUser>;
};

export function contactEvidence(person: Person, user: UnifiUser) {
  const { email, phone } = syncIdentityContacts(person);
  const emails = [
    identityEmail(user.user_email),
    identityEmail(user.email),
  ].filter(Boolean);
  const name = normalizeResidentName(person.firstName, person.lastName);
  return {
    sameEmail: !!email && emails.includes(email),
    samePhone: !!phone && phone === identityPhone(user.phone),
    sameName:
      !!name && name === normalizeResidentName(user.first_name, user.last_name),
  };
}

// Never accept an arbitrary console ID from a browser. Look up the resident's
// contacts again and read the exact account, even on the confirmation path.
export async function findGateContacts(person: Person, reader: Reader, includeNameOnly = false) {
  const { email, phone } = syncIdentityContacts(person);
  const ids = new Set<string>();
  for (const key of [
    email || phone,
    normalizeResidentName(person.firstName, person.lastName),
  ].filter(Boolean)) {
    for (const hit of await reader.searchUsers(key)) {
      if (typeof hit?.id !== "string" || !hit.id.trim())
        throw new Error("Invalid gate search result");
      ids.add(hit.id);
    }
  }
  const matches: UnifiUser[] = [];
  for (const id of ids) {
    const user = await reader.getUser(id);
    if (!user || user.id !== id) throw new Error("Invalid gate account read");
    const evidence = contactEvidence(person, user);
    if (evidence.sameEmail || evidence.samePhone || (includeNameOnly && evidence.sameName)) matches.push(user);
  }
  return matches;
}

export function gateCandidate(
  person: Person,
  siteId: number,
  user: UnifiUser,
  blocked: boolean,
) {
  const data = {
    accountId: user.id,
    name: `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim(),
    email: [...new Set([user.user_email, user.email].filter(Boolean))].join(
      " / ",
    ),
    phone: user.phone ?? "",
  };
  const snapshot = createHash("sha256")
    .update(
      JSON.stringify([
        siteId,
        person.id,
        person.firstName,
        person.lastName,
        syncIdentityContacts(person),
        data,
      ]),
    )
    .digest("hex");
  return { ...data, snapshot, blocked };
}

export function selectedGateAccount(
  candidates: ReturnType<typeof gateCandidate>[],
  selection: { accountId: string; snapshot: string },
) {
  return candidates.find(
    (c) =>
      !c.blocked &&
      c.accountId === selection.accountId &&
      c.snapshot === selection.snapshot,
  );
}
