import type { UnifiImportCandidate, UnifiImportSitePreview, ImportResidentMatch } from "@workspace/api-client-react";

export interface NameReviewPair {
  key: string;
  siteId: number;
  siteName: string;
  user: UnifiImportCandidate;
  resident: ImportResidentMatch;
}

const namePart = (value: string) =>
  value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const fullName = (first: string, last: string) => `${namePart(first)}:${namePart(last)}`;

/** Proposals only. A name match never becomes a link without explicit staff approval. */
export function eligibleNameReviewPairs(
  sites: UnifiImportSitePreview[],
  alreadySelected: ReadonlySet<string>,
): NameReviewPair[] {
  const pairs: NameReviewPair[] = [];
  for (const site of sites) {
    if (site.loading || site.queued || site.error) continue;
    const incomingCounts = new Map<string, number>();
    for (const user of site.users) {
      const name = fullName(user.firstName, user.lastName);
      incomingCounts.set(name, (incomingCounts.get(name) ?? 0) + 1);
    }
    for (const user of site.users) {
      const key = `${site.siteId}:${user.unifiUserId}`;
      if (alreadySelected.has(key) || user.matchStatus !== "review" || user.alreadyImported) continue;
      const first = namePart(user.firstName);
      const last = namePart(user.lastName);
      if (!first || !last || incomingCounts.get(`${first}:${last}`) !== 1) continue;
      const candidates = user.matchCandidates ?? [];
      const localNames = candidates.filter(candidate =>
        candidate.firstName !== undefined && candidate.lastName !== undefined
        && fullName(candidate.firstName, candidate.lastName) === `${first}:${last}`);
      if (localNames.length !== 1) continue;
      const resident = localNames[0];
      // Missing new metadata (e.g. a server still serving the old contract) is
      // unsafe, not permission to infer uniqueness from the display name.
      if (resident.archived || resident.role !== "resident" || resident.bulkNameMatchSafe !== true) continue;
      pairs.push({ key, siteId: site.siteId, siteName: site.siteName, user, resident });
    }
  }
  return pairs;
}