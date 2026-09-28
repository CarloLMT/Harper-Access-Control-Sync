import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { manifestSummary, pushPlateRow, type PlateClient } from "./plate-push";
import { reconcilePlateMembership, selectedPlateKeys, validPlate, summarizePlateRun, plateBlockers, platePreviewSelection, plateSchemaUnavailable, type PlateRow, type PlateResult, type PlateRun } from "./plate-push-safety";
import { plateResidentCohort } from "./plate-priority-manifest";
import { matchesPlateApproval } from "./plate-push-approval";

test("durable approval authorizes exactly its executable subset, version and expiry", () => {
  const approval = { version: 1 as const, keys: ["east:1", "west:1"], snapshot: "db-version", expires: 100 };
  assert.equal(matchesPlateApproval(approval, ["east:1", "west:1"], 99), true);
  assert.equal(matchesPlateApproval(approval, ["east:1"], 99), false);
  assert.equal(matchesPlateApproval(approval, ["east:1", "west:1", "west:2"], 99), false);
  assert.equal(matchesPlateApproval(approval, approval.keys, 100), false);
  assert.equal(matchesPlateApproval({ ...approval, expires: NaN }, approval.keys, 99), false);
  assert.equal(matchesPlateApproval({ ...approval, version: 2 } as never, approval.keys, 99), false);
});

const row: PlateRow = { rowKey: "east:1", residentId: 1, siteLabel: "East", currentName: "Test Person",
  currentPlates: ["ABC123", "XYZ789"], archived: false, siteId: 1, siteSlug: "east-gate-nvr",
  siteName: "East", mappedUserId: "account-1", eligible: true, blockedReasons: [] };
const result = (): PlateResult => ({ rowKey: row.rowKey, residentId: 1, siteLabel: "East", status: "running", added: 0, alreadyPresent: 0, error: null });
function fake(initial: string[] = []) {
  const plates = new Set(initial), calls: string[] = [];
  const user = () => ({ id: "account-1", first_name: "Test", last_name: "Person", employee_number: "1",
    license_plates: [...plates].map(credential => ({ credential, credential_type: "license", credential_status: "active" })) });
  const client: PlateClient = {
    getUserStrict: async () => { calls.push("read"); return user(); },
    listUsersStrict: async () => { calls.push("inventory"); return [user()]; },
    assignLicensePlates: async (id, values) => { assert.equal(id, "account-1"); calls.push(`plate:${values.join()}`); values.forEach(p => plates.add(p)); },
  };
  return { client, plates, calls, user };
}
test("cohort contains 2071 verified immutable identities, no CSV readiness or credential data", () => {
  assert.deepEqual(manifestSummary, { requested: 2071, verified: 2071, unresolved: 0, referenceRows: 4142 });
  assert.equal(new Set(plateResidentCohort.map(r => r.residentId)).size, 2071);
  assert.ok(plateResidentCohort.every(r => Object.keys(r).sort().join() === "createdAt,residentId"));
});
test("membership survives renamed residents but rejects reused IDs and missing records", () => {
  const cohort = [{ residentId: 1, createdAt: "2026-05-15T18:24:28.2831+00:00" },
    { residentId: 2, createdAt: "2026-05-15T18:24:28.2831+00:00" },
    { residentId: 3, createdAt: "2026-05-15T18:24:28.2831+00:00" }];
  const residents = [{ id: 1, createdAt: "2026-05-15T18:24:28.283100", firstName: "Renamed" },
    { id: 2, createdAt: "2026-05-15T18:24:28.283101", firstName: "Wrong person" }];
  assert.deepEqual(reconcilePlateMembership(cohort, residents), { matchedIds: [1], missing: 1, mismatched: 1 });
});
test("selection rejects invalid/unbounded keys and deduplicates exact rows", () => {
  const known = new Set(["east", "west"]);
  assert.deepEqual(selectedPlateKeys(["east", "east", "west"], known), ["east", "west"]);
  for (const input of [[], ["unknown"], [3], null, Array(4143).fill("east")])
    assert.throws(() => selectedPlateKeys(input, known));
  assert.ok(validPlate("TXC8487")); assert.ok(!validPlate("NONE")); assert.ok(!validPlate("A/B"));
});
test("local eligibility fails closed for every conservative selection rule", () => {
  const safe = { residentPresent: true, archived: false, currentName: "Test Person", csvName: "Test Person",
    batch: "NOW", hasBadPlate: false, siteActive: true, supported: true, authenticated: true,
    mappedUserId: "account-1", mappingCount: 1, sharedAccount: false, duplicateName: false,
    mergeLocked: false, currentPlates: ["ABC123"], sharedPlate: false };
  assert.deepEqual(plateBlockers(safe), []);
  assert.deepEqual(plateBlockers({ ...safe, currentName: "Renamed Person", batch: "LATER", hasBadPlate: true, currentPlates: ["NEW123"] } as typeof safe), []);
  const cases = [{ residentPresent: false }, { archived: true }, { siteActive: false }, { supported: false },
    { authenticated: false }, { mappedUserId: null }, { mappingCount: 2 }, { sharedAccount: true },
    { mergeLocked: true }, { currentPlates: [] },
    { currentPlates: ["INVALID!"] }, { sharedPlate: true }];
  for (const unsafe of cases) assert.ok(plateBlockers({ ...safe, ...unsafe }).length > 0, JSON.stringify(unsafe));
  assert.deepEqual(plateBlockers({ ...safe, duplicateName: true }), []);
  assert.ok(plateBlockers({ ...safe, duplicateName: true, sharedAccount: true }).length);
});
test("preview retains blocked rows while authorizing only the explicit ready subset", () => {
  const blocked = { ...row, rowKey: "east:2", residentId: 2, eligible: false, blockedReasons: ["No current database vehicle plates"] };
  const preview = platePreviewSelection([row, blocked]);
  assert.equal(preview.rows.length, 2);
  assert.deepEqual(preview.executableKeys, ["east:1"]);
  assert.equal(preview.eligibleCount, 1);
  assert.equal(preview.blockedCount, 1);
  assert.deepEqual(preview.gateCounts, { East: 1 });
  const allBlocked = platePreviewSelection([blocked]);
  assert.equal(allBlocked.eligibleCount, 0);
  assert.deepEqual(allBlocked.rows[0].blockedReasons, blocked.blockedReasons);
  assert.deepEqual(allBlocked.executableKeys, []);
  assert.throws(() => selectedPlateKeys(allBlocked.executableKeys, new Set(["east:2"])));
});
test("missing production safety schema is identified without bypassing checks", () => {
  assert.ok(plateSchemaUnavailable({ cause: { code: "42703" } }));
  assert.ok(plateSchemaUnavailable({ code: "42P01" }));
  assert.equal(plateSchemaUnavailable({ code: "08006" }), false);
});
test("only missing DB plates are added, manual extras preserved, present counted", async () => {
  const f = fake(["ABC123", "MANUAL9"]), r = result();
  await pushPlateRow(row, f.client, r, async () => {});
  assert.equal(r.alreadyPresent, 1); assert.equal(r.added, 1);
  assert.deepEqual(f.calls.filter(c => c.startsWith("plate:")), ["plate:XYZ789"]);
  assert.ok(f.plates.has("MANUAL9")); assert.ok(!f.plates.has("UNTRUSTED"));
});
test("already-present is read-only", async () => {
  const f = fake(row.currentPlates), r = result();
  await pushPlateRow(row, f.client, r, async () => {});
  assert.deepEqual(f.calls, ["read"]); assert.equal(r.alreadyPresent, 2); assert.equal(r.added, 0);
});
test("blocked row and wrong remote identity never write", async () => {
  const f = fake();
  await assert.rejects(pushPlateRow({ ...row, eligible: false }, f.client, result(), async () => {}));
  f.client.getUserStrict = async () => ({ ...f.user(), first_name: "Other" });
  await assert.rejects(pushPlateRow(row, f.client, result(), async () => {}), /identity/);
  assert.ok(!f.calls.some(c => c.startsWith("plate:")));
});
test("conflicting remote ownership fails closed", async () => {
  const f = fake();
  f.client.listUsersStrict = async () => [{ ...f.user(), id: "another",
    license_plates: [{ credential: "ABC123", credential_type: "license", credential_status: "active" }] }];
  await assert.rejects(pushPlateRow(row, f.client, result(), async () => {}), /another remote/);
  assert.ok(!f.calls.some(c => c.startsWith("plate:")));
});
test("missing remote inventories and incomplete list fail closed", async () => {
  const f = fake();
  f.client.listUsersStrict = async () => [{ id: "other", first_name: "Other", last_name: "User" }];
  await assert.rejects(pushPlateRow(row, f.client, result(), async () => {}), /inventory/);
  assert.ok(!f.calls.some(c => c.startsWith("plate:")));
});
test("partial plate result retained; provider acceptance is not completion", async () => {
  const f = fake(), r = result();
  f.client.assignLicensePlates = async (_id, values) => { if (values[0] === "ABC123") f.plates.add("ABC123"); };
  await assert.rejects(pushPlateRow(row, f.client, r, async () => {}), /readback/);
  assert.equal(r.added, 1);
});
test("timed out write only counts if same-user readback confirms", async () => {
  const f = fake(), r = result();
  f.client.assignLicensePlates = async (_id, values) => { values.forEach(p => f.plates.add(p)); throw Error("timeout"); };
  await pushPlateRow(row, f.client, r, async () => {});
  assert.equal(r.added, 2);
});
test("exact-user initial omission permits first plate, but final omission cannot certify it", async () => {
  const f = fake(), r = result();
  f.client.getUserStrict = async () => f.plates.size ? f.user()
    : { id: "account-1", first_name: "Test", last_name: "Person", employee_number: "1" };
  await pushPlateRow(row, f.client, r, async () => {});
  assert.equal(r.added, 2);
  const bad = fake();
  bad.client.getUserStrict = async () => ({ id: "account-1", first_name: "Test", last_name: "Person" });
  await assert.rejects(pushPlateRow(row, bad.client, result(), async () => {}), /inventory/);
});
test("a changing remote identity between inventory and write is blocked", async () => {
  const f = fake();
  let reads = 0;
  f.client.getUserStrict = async () => ({ ...f.user(), first_name: ++reads === 1 ? "Test" : "Changed" });
  await assert.rejects(pushPlateRow(row, f.client, result(), async () => {}), /identity changed/);
  assert.ok(!f.calls.some(c => c.startsWith("plate:")));
});
test("cooperative cancellation stops before next write", async () => {
  const f = fake();
  await assert.rejects(pushPlateRow(row, f.client, result(), async () => { throw Error("Cancelled"); }), /Cancelled/);
  assert.ok(!f.calls.some(c => c.startsWith("plate:")));
});
test("a remote account deactivated after inventory cannot receive plates", async () => {
  const f = fake();
  let reads = 0;
  f.client.getUserStrict = async () => ({ ...f.user(), status: ++reads === 1 ? "ACTIVE" : "INACTIVE" });
  await assert.rejects(pushPlateRow(row, f.client, result(), async () => {}), /identity changed/);
  assert.ok(!f.calls.some(c => c.startsWith("plate:")));
});
test("summary distinguishes failed partial work from full success", () => {
  const run = { results: [{ ...result(), status: "failed", added: 1, alreadyPresent: 2 }] } as PlateRun;
  summarizePlateRun(run);
  assert.equal(run.failed, 1); assert.equal(run.completed, 1); assert.equal(run.added, 1); assert.equal(run.alreadyPresent, 2);
});
test("plate orchestration has no full-sync or other credential mutation imports", () => {
  const source = readFileSync("src/lib/plate-push.ts", "utf8");
  for (const forbidden of ["sync-engine", "assignPinToUser", "assignNfcToUser", "assignPoliciesToUser", "createUser(", "deleteUser(", "updateUser(", "syncBatchesTable", "syncSessionsTable"])
    assert.ok(!source.includes(forbidden), forbidden);
});