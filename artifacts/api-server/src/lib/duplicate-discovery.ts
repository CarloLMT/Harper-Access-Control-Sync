import { fingerprint, normalizeDuplicateName, sameIdentity, type CandidateGroup, type Row } from "./duplicate-planner";

export const pairKey = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`;

/** Complete local inventory only: no resident-list pagination, CSV, or controller calls. */
export async function readDiscoveryInventory(query: (sql: string) => Promise<{ rows: Row[] }>) {
  const residents = (await query("SELECT id, first_name, last_name, email, phone, address, unit_number, archived_at, merged_into FROM residents ORDER BY id")).rows;
  const distinct = (await query("SELECT resident_low, resident_high FROM duplicate_distinct_pairs")).rows;
  return discoverDuplicates(residents, distinct);
}

export function discoverDuplicates(residents: Row[], distinct: Row[]) {
  const excluded = new Set(distinct.map(p => pairKey(p.resident_low, p.resident_high)));
  const active = residents.filter(r => !r.archived_at && !r.merged_into);
  const cohorts = new Map<string, Row[]>();
  for (const r of active) {
    if (!normalizeDuplicateName(r.first_name) || !normalizeDuplicateName(r.last_name)) continue;
    const name = normalizeDuplicateName(`${r.first_name} ${r.last_name}`);
    cohorts.set(name, [...(cohorts.get(name) ?? []), r]);
  }
  const groups: CandidateGroup[] = [];
  const add = (members: Row[]) => {
    const high = members.every((a, i) => members.slice(i + 1).every(b => sameIdentity(a, b)));
    groups.push({
      group: `db-${fingerprint(members.map(r => r.id)).slice(0, 12)}`, disposition: "review",
      rows: members.map(r => ({ id: r.id, confidence: high ? "HIGH" : "LOW",
        source: { first_name: r.first_name ?? "", last_name: r.last_name ?? "", address: r.address ?? "" } })),
    });
  };
  for (const members of cohorts.values()) {
    if (members.length < 2) continue;
    const hasExclusion = members.some((a, i) => members.slice(i + 1).some(b => excluded.has(pairKey(a.id, b.id))));
    if (!hasExclusion) add(members);
    // Do not reconnect a known-distinct pair through a third person.
    else for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++)
      if (!excluded.has(pairKey(members[i]!.id, members[j]!.id))) add([members[i]!, members[j]!]);
  }
  return {
    source: "database" as const, totalProfiles: residents.length, activeProfiles: active.length,
    archivedProfiles: residents.filter(r => !!r.archived_at).length,
    mergedProfiles: residents.filter(r => !!r.merged_into).length,
    excludedProfiles: residents.length - active.length,
    rowCount: new Set(groups.flatMap(g => g.rows.map(r => r.id))).size,
    groupCount: groups.length, groups,
  };
}