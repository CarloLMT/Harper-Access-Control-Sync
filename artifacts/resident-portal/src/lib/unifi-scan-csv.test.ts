import { strict as assert } from "node:assert";
import { test } from "node:test";
import { buildUnifiScanCsv } from "./unifi-scan-csv";
import type { UnifiImportSitePreview } from "@workspace/api-client-react";

const site: UnifiImportSitePreview = {
  siteId: 1, siteName: "Pool Barn NVR", siteSlug: "pool", loading: false,
  queued: false, progressCount: 2, users: [
    { unifiUserId: "001", firstName: 'José, "Joe"', lastName: "Smith\nJones",
      email: "=FORMULA()", groups: ["Residents", "Pool"], credentialCount: 2,
      licensePlateCount: 1, alreadyImported: false,
      credentialInventory: { nfcTokens: ["=NFC"], pinToken: "0042", pinAvailable: true,
        touchPassId: null, touchPassStatus: null, touchPassAvailable: true,
        licensePlates: ["ABC123"], inactiveLicensePlates: ["OLD123"] } },
    { unifiUserId: "002", firstName: "Jane", lastName: "Smith", groups: [],
      credentialCount: 0, licensePlateCount: 0, alreadyImported: true, existingResidentId: 42 },
  ],
};

test("exports both import states and all scan fields with safe CSV quoting", () => {
  const { csv, count } = buildUnifiScanCsv([site]);
  assert.equal(count, 2);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes('"José, ""Joe"""'));
  assert.ok(csv.includes('"Smith\nJones"'));
  assert.ok(csv.includes("\"'=FORMULA()\""));
  assert.ok(csv.includes('"Residents; Pool","2","1","Ready to import","","\'=NFC","0042","","","ABC123","OLD123"'));
  assert.ok(csv.includes("PIN Token (may be hash; plaintext not guaranteed)"));
  assert.ok(csv.includes('"Already imported","42"'));
  assert.ok(csv.includes('"Unavailable (not verified)"'));
});

test("unavailable inventory is not exported as a confirmed zero or a fabricated plate", () => {
  const { csv } = buildUnifiScanCsv([{ ...site, users: [{
    ...site.users[0], credentialCount: 0, licensePlateCount: 0,
    credentialInventory: { nfcTokens: null, pinToken: null, pinAvailable: false,
      touchPassId: null, touchPassStatus: null, touchPassAvailable: false,
      licensePlates: null, inactiveLicensePlates: null },
  }] }]);
  assert.ok(csv.includes('"Unavailable (not verified)","Unavailable (not verified)","Ready to import"'));
  assert.ok(!csv.includes('"ABC123"'));
});

test("combined export keeps site provenance; per-site export is limited to that site", () => {
  const other = { ...site, siteId: 2, siteName: "West Gate NVR" };
  const combined = buildUnifiScanCsv([site, other]);
  assert.equal(combined.count, 4);
  assert.ok(combined.csv.includes('"West Gate NVR","2"'));
  const single = buildUnifiScanCsv([other]);
  assert.equal(single.count, 2);
  assert.ok(!single.csv.includes("Pool Barn NVR"));
});

test("never exports incomplete, queued or failed inventories", () => {
  assert.equal(buildUnifiScanCsv([
    { ...site, loading: true }, { ...site, queued: true }, { ...site, error: "Scan failed" },
  ]).count, 0);
  assert.equal(buildUnifiScanCsv([]).count, 0);
  assert.equal(buildUnifiScanCsv([site, { ...site, loading: true }]).count, 2);
});