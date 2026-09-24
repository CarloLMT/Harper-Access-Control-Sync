import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { UnifiImportSitePreview, UnifiImportCandidate } from "@workspace/api-client-react";
import { eligibleNameReviewPairs } from "./import-name-review";

const resident = { id: 7, name: "Jane Smith", firstName: "Jane", lastName: "Smith", role: "resident",
  archived: false, bulkNameMatchSafe: true, email: "", address: "" };
const user: UnifiImportCandidate = {
  unifiUserId: "u1", firstName: "Jane", lastName: "Smith", alreadyImported: false,
  groups: [], credentialCount: 0, licensePlateCount: 0, matchStatus: "review",
  matchCandidates: [resident],
};
const site: UnifiImportSitePreview = {
  siteId: 1, siteName: "North", siteSlug: "north", loading: false, queued: false,
  progressCount: 1, users: [user],
};
const get = (sites: UnifiImportSitePreview[], selected = new Set<string>()) =>
  eligibleNameReviewPairs(sites, selected);

test("proposes only exact normalized full first AND last name (not fuzzy/partial)", () => {
  assert.equal(get([site]).length, 1);
  assert.equal(get([{ ...site, users: [{ ...user, firstName: "JÁNE", lastName: "Smith-" }] }]).length, 1);
  for (const [firstName, lastName] of [["Jan", "Smith"], ["Jane", "Smi"], ["Jane Smith", ""], ["", "Smith"], ["Janes", "Smith"]]) {
    assert.equal(get([{ ...site, users: [{ ...user, firstName, lastName }] }]).length, 0);
  }
});

test("excludes duplicate incoming names on the same site across all scan rows", () => {
  assert.equal(get([{ ...site, users: [user, { ...user, unifiUserId: "u2", matchStatus: "linked" }] }]).length, 0);
  assert.equal(get([site, { ...site, siteId: 2, siteName: "South" }]).length, 2);
});

test("excludes ambiguous local matches including archived, nonresident, and unknown metadata", () => {
  for (const other of [{ ...resident, id: 8, archived: true }, { ...resident, id: 8, role: "staff" }]) {
    assert.equal(get([{ ...site, users: [{ ...user, matchCandidates: [resident, other] }] }]).length, 0);
  }
  for (const unsafe of [{ ...resident, archived: true }, { ...resident, role: "staff" },
    { ...resident, bulkNameMatchSafe: false }, { ...resident, bulkNameMatchSafe: undefined }]) {
    assert.equal(get([{ ...site, users: [{ ...user, matchCandidates: [unsafe] }] }]).length, 0);
  }
});

test("vetoes preview strong identifier or site account conflicts and skips existing selections", () => {
  assert.equal(get([{ ...site, users: [{ ...user, matchCandidates: [{ ...resident, bulkNameMatchSafe: false }] }] }]).length, 0);
  assert.equal(get([site], new Set(["1:u1"])).length, 0);
  assert.equal(get([{ ...site, users: [{ ...user, matchStatus: "match" }] }]).length, 0);
});

test("includes every page of a completed scan but no incomplete or failed scans", () => {
  const many = { ...site, users: Array.from({ length: 125 }, (_, i) => ({ ...user, unifiUserId: `u${i}`,
    firstName: `Jane${i}`, matchCandidates: [{ ...resident, firstName: `Jane${i}` }] })) };
  assert.equal(get([many]).length, 125);
  assert.equal(get([{ ...many, loading: true }, { ...many, queued: true }, { ...many, error: "Failed" }]).length, 0);
});