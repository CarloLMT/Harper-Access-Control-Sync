import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIntercomReport, reportCsv, reportWorksheet, type LinkedAccount } from "./intercom-read-only-report";
import { requiresAdmin } from "./admin-access";

const sites = [
  { id: 1, slug: "east-gate-nvr", name: "East Gate NVR" },
  { id: 2, slug: "west-gate-nvr", name: "West Gate NVR" },
];
const account = (overrides: Partial<LinkedAccount> = {}): LinkedAccount => ({
  siteId: 1, siteSlug: "east-gate-nvr", siteName: "East Gate NVR",
  residentId: 17, firstName: "Tina", lastName: "Patel", address: "10461 Wild Rice",
  archivedAt: null, mergedInto: null, unifiUserId: "user-17",
  ...overrides,
});

test("report uses only explicit Resident ID/site links, never name to infer another site's user", () => {
  const result = buildIntercomReport(sites, [account(), account({ siteId: 2, residentId: 18, unifiUserId: "user-18" })]);
  assert.equal(result[0]!.rows[0]!.intendedLabel, "Patel – 10461 Wild Rice");
  assert.equal(result[0]!.rows[0]!.unifiUserId, "user-17");
  assert.equal(result[1]!.rows[0]!.unifiUserId, "user-18");
  assert.equal(result[0]!.rows[0]!.invitationStatus, "Unavailable");
  assert.equal(result[0]!.rows[0]!.directoryStatus, "Unavailable");
});

test("duplicates, archived, merged and absent IDs are flagged without inventing controller facts", () => {
  const rows = buildIntercomReport(sites, [
    account(), account({ residentId: 99, archivedAt: new Date(), mergedInto: 17 }),
    account({ residentId: 101, unifiUserId: null, address: null }),
  ])[0]!.rows;
  assert.match(rows[0]!.flags.join(" "), /multiple Resident IDs/);
  assert.match(rows[1]!.flags.join(" "), /Archived local resident/);
  assert.match(rows[1]!.flags.join(" "), /Merged into Resident ID 17/);
  assert.match(rows[2]!.flags.join(" "), /Missing UniFi user ID/);
  assert.equal(rows[2]!.intendedLabel, "");
  assert.equal(rows[2]!.invitationStatus, "Unavailable");
  assert.equal(rows[2]!.directoryStatus, "Unavailable");
});

test("site CSV and workbook sheet preserve text identifiers and neutralize formulas", () => {
  const site = buildIntercomReport(sites, [account({ firstName: "=HYPERLINK(1)", unifiUserId: "+123" })])[0]!;
  const csv = reportCsv(site);
  assert.match(csv, /"'\+123"/);
  assert.match(csv, /"'=HYPERLINK\(1\) Patel"/);
  assert.match(csv, /"Unavailable"/);
  const xml = reportWorksheet(site);
  assert.match(xml, /t="inlineStr"/);
  assert.doesNotMatch(xml, /<f>/);
  assert.match(xml, /Patel – 10461 Wild Rice/);
});

test("admin gate applies to read-only intercom report and exports", () => {
  assert.equal(requiresAdmin("GET", "/sync/intercom/report"), true);
  assert.equal(requiresAdmin("GET", "/sync/intercom/report/export"), true);
});