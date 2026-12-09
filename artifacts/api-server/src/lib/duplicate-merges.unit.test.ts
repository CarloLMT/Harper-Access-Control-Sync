import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { distinctCredentialCount, executionBlocker, fingerprint, parseCandidateCsv, planLocal, recommendPrimary, reportCsv, sameIdentity, type Row } from "./duplicate-planner";
import { applyMergeRemoteTarget, confirmsMergeCredentials } from "./duplicate-remote-stage";
import type { UnifiSiteClient, UnifiUser } from "./unifi";
import { BackupSequenceManifest } from "./duplicate-backup-manifest";
import { discoverDuplicates, readDiscoveryInventory } from "./duplicate-discovery";
import { ScanDuplicateDatabaseBody, ScanDuplicateDatabaseResponse } from "@workspace/api-zod";
import { duplicateCredentialCollision } from "./duplicate-local-transfer";

test("merge blocks local credential collisions outside the reviewed group including unsynced owners", () => {
  assert.equal(duplicateCredentialCollision([1, 2], [
    { resident_id: 1, type: "pin", pin_value: "0123" },
    { resident_id: 3, type: "pin", pin_value: "0123" },
  ], []), true);
  assert.equal(duplicateCredentialCollision([1, 2], [
    { resident_id: 1, type: "nfc", nfc_token: "ABC" },
  ], [{ resident_id: 3, nfc_card: "abc" }]), true);
  assert.equal(duplicateCredentialCollision([1, 2], [], [
    { resident_id: 1, license_plate: "TX ABC-123" },
    { resident_id: 3, license_plate: "ABC123" },
  ]), true);
  assert.equal(duplicateCredentialCollision([1, 2], [
    { resident_id: 1, type: "pin", pin_value: "0123" },
    { resident_id: 2, type: "pin", pin_value: "0123" },
    { resident_id: 3, type: "pin", pin_value: "123" },
  ], []), false);
});

test("database scan API contract validates server counts and strict initial-scan flag", () => {
  assert.equal(ScanDuplicateDatabaseBody.parse({ onlyIfMissing: true }).onlyIfMissing, true);
  assert.throws(() => ScanDuplicateDatabaseBody.parse({ onlyIfMissing: "false" }));
  const scan = discoverDuplicates([resident(1), resident(2)], []);
  const result = ScanDuplicateDatabaseResponse.parse({ ...scan, id: "synthetic", createdAt: "2026-01-01T00:00:00Z" });
  assert.equal(result.source, "database");
  assert.equal(result.totalProfiles, 2);
  assert.equal(result.groups[0]!.rows[0]!.confidence, "HIGH");
  assert.throws(() => ScanDuplicateDatabaseResponse.parse({ ...result, source: "csv" }));
});

test("database discovery reads complete inventory without pagination or CSV", async () => {
  const profiles = Array.from({ length: 1501 }, (_, i) => resident(i + 1, { last_name: `Unique ${i}` }));
  profiles.push(resident(2000, { last_name: "Unique 1500" }));
  const queries: string[] = [];
  const result = await readDiscoveryInventory(async sql => {
    queries.push(sql);
    return { rows: sql.includes("FROM residents") ? profiles : [] };
  });
  assert.equal(result.totalProfiles, 1502);
  assert.deepEqual(result.groups[0]?.rows.map(r => r.id), [1501, 2000]);
  assert.equal(result.source, "database");
  assert.ok(queries.every(sql => !/LIMIT|OFFSET/i.test(sql)));
});
test("rescans discover changed profiles and new duplicates; archived and merged excluded", () => {
  const profiles = [resident(1), resident(2, { last_name: "Other" }), resident(3, { archived_at: "2026-01-01" }), resident(4, { merged_into: 1 })];
  assert.equal(discoverDuplicates(profiles, []).groupCount, 0);
  profiles[1]!.last_name = "Resident";
  profiles.push(resident(5));
  const result = discoverDuplicates(profiles, []);
  assert.equal(result.totalProfiles, 5);
  assert.equal(result.activeProfiles, 3);
  assert.equal(result.archivedProfiles, 1);
  assert.equal(result.mergedProfiles, 1);
  assert.equal(result.excludedProfiles, 2);
  assert.deepEqual(result.groups[0]?.rows.map(r => r.id), [1, 2, 5]);
});
test("database candidates require names; shared contacts alone are not candidates", () => {
  assert.equal(discoverDuplicates([resident(1), resident(2, { last_name: "Different" })], []).groupCount, 0);
  const nameOnly = discoverDuplicates([resident(1, { email: null }), resident(2, { email: null })], []);
  assert.ok(nameOnly.groups[0]!.rows.every(r => r.confidence === "LOW"));
  assert.equal(discoverDuplicates([resident(1), resident(2, { first_name: " TEST " })], []).groups[0]!.rows[0]!.confidence, "HIGH");
});
test("mixed evidence cohorts never gain high confidence through a bridge", () => {
  const profiles = [resident(1, { phone: "5551234567" }), resident(2), resident(3, { email: null, phone: "5551234567" })];
  const result = discoverDuplicates(profiles, []);
  assert.ok(result.groups[0]!.rows.every(r => r.confidence === "LOW"));
  const planned = planLocal(result.groups[0]!, { ...tables(), residents: profiles }, [site], 1);
  assert.equal(planned.identityConfirmed, false);
  assert.equal(planned.eligibleHigh, false);
});
test("persistent not-duplicate pair cannot be regrouped via a third resident", () => {
  const result = discoverDuplicates([resident(1), resident(2), resident(3)], [{ resident_low: 1, resident_high: 3 }]);
  assert.equal(result.groupCount, 2);
  assert.ok(result.groups.every(g => !(g.rows.some(r => r.id === 1) && g.rows.some(r => r.id === 3))));
  assert.equal(discoverDuplicates([resident(1), resident(2)], [{ resident_low: 1, resident_high: 2 }]).groupCount, 0);
});
test("different apartment units and invalid short phones do not corroborate identity", () => {
  assert.equal(sameIdentity(resident(1, { email: null, address: "1 Main", unit_number: "A", phone: "1" }),
    resident(2, { email: null, address: "1 Main", unit_number: "B", phone: "1" })), false);
  assert.equal(sameIdentity(resident(1, { email: null, phone: "+1 (555) 123-4567" }),
    resident(2, { email: null, phone: "5551234567" })), true);
});
const resident = (id: number, overrides: Row = {}) => ({
  id, first_name: "Test", last_name: "Resident", email: "synthetic@example.test",
  phone: null, address: null, created_at: "2020-01-01T00:00:00Z", role: "resident",
  ...overrides,
});
const group = { group: "synthetic", disposition: "review", rows: [1, 2].map(id => ({ id, confidence: "HIGH", source: {} })) };
const tables = () => ({ residents: [resident(1), resident(2)], credentials: [], vehicles: [], resident_access_policies: [],
  resident_groups: [], resident_unifi_accounts: [], tickets: [], tenant_registrations: [], access_events: [] });
const site = { siteId: 1, accounts: [{ residentId: 1, remoteUserId: "synthetic-user" }], status: "confirmed", detail: "Synthetic only" };
test("restore manifest extracts exact sequence states without treating COPY data as SQL", () => {
  const manifest = new BackupSequenceManifest();
  manifest.feed("COPY public.example (value) FROM stdin;\nSELECT pg_catalog.setval('public.fake_seq', 999, true);\n\\.\nSELECT pg_catalog.set");
  manifest.feed("val('public.residents_id_seq', 42, true);\nSELECT pg_catalog.setval('public.credentials_id_seq', 1, false);\n");
  manifest.finish();
  assert.equal(manifest.sequences.has("fake_seq"), false);
  assert.deepEqual(manifest.sequences.get("residents_id_seq"), { lastValue: "42", isCalled: true });
  assert.deepEqual(manifest.sequences.get("credentials_id_seq"), { lastValue: "1", isCalled: false });
});
test("restore manifest rejects incomplete COPY and ambiguous repeated sequence state", () => {
  const manifest = new BackupSequenceManifest();
  manifest.feed("COPY public.example (value) FROM stdin;\n");
  assert.throws(() => manifest.finish(), /incomplete/);
  const duplicate = new BackupSequenceManifest();
  const setval = "SELECT pg_catalog.setval('public.residents_id_seq', 42, true);\n";
  duplicate.feed(setval);
  assert.throws(() => duplicate.feed(setval), /repeated/);
});

test("supplied CSV parser preserves all 130 rows and all 63 groups without accessing DB/controller", () => {
  const path = resolve(process.cwd(), "../../attached_assets/duplicate_residents_1790313859778.csv");
  const groups = parseCandidateCsv(readFileSync(path, "utf8"));
  assert.equal(groups.length, 63);
  assert.equal(groups.reduce((n, g) => n + g.rows.length, 0), 130);
});
test("CSV supports quoted commas and newlines; malformed and overlapping candidates are rejected", () => {
  const parsed = parseCandidateCsv('group,match_confidence,id,first_name\r\n1,HIGH,1,"Test,\nName"\r\n1,HIGH,2,Other');
  assert.equal(parsed[0]!.rows[0]!.source.first_name, "Test,\nName");
  assert.throws(() => parseCandidateCsv('group,match_confidence,id\n1,HIGH,1\n2,HIGH,1'), /more than once/);
  assert.throws(() => parseCandidateCsv('group,match_confidence,id\n1,HIGH,"1'), /Unterminated/);
});
test("primary selection prioritizes gates, distinct credentials, oldest timestamp, then stable ID", () => {
  const residents = [resident(3), resident(2), resident(1)];
  const counts = new Map(residents.map(r => [r.id, { gates: 1, credentials: 1, complete: true }]));
  assert.equal(recommendPrimary(residents, counts), 1);
  counts.get(2)!.credentials = 2;
  assert.equal(recommendPrimary(residents, counts), 2);
  counts.get(3)!.gates = 2;
  assert.equal(recommendPrimary(residents, counts), 3);
  counts.get(3)!.complete = false;
  assert.equal(recommendPrimary(residents, counts), null);
});
test("credential inventory counts NFC, PIN, mobile, vehicle, plate, EZ, toll and vehicle NFC distinctly", () => {
  const data: Record<string, Row[]> = tables();
  data.credentials = [
    { resident_id: 1, type: "pin", pin_value: "1111" }, { resident_id: 1, type: "pin", pin_value: "1111" },
    { resident_id: 1, type: "nfc", nfc_token: "ABC" }, { resident_id: 1, type: "mobile_app", id: 9 },
  ];
  data.vehicles = [{ id: 1, resident_id: 1, license_plate: "A1", rfid_tag: "EZ1", toll_tag_number: "T1", nfc_card: "ABC" }];
  assert.equal(distinctCredentialCount(1, data), 7);
});
test("same names without corroborating contact are not identity confirmation", () => {
  assert.equal(sameIdentity(resident(1, { email: null }), resident(2, { email: null })), false);
  assert.equal(sameIdentity(resident(1, { first_name: "  TEST " }), resident(2)), true);
  assert.equal(sameIdentity(resident(1, { email: null, phone: "(555) 123-4567" }), resident(2, { email: null, phone: "5551234567" })), true);
});
test("missing IDs remain in dry-run with an explicit blocker", () => {
  const data = tables(); data.residents.pop();
  const plan = planLocal(group, data, [site], 1);
  assert.deepEqual(plan.secondaryIds, [2]);
  assert.ok(plan.blockers.some(b => b.startsWith("MISSING_RESIDENT")));
});
test("different PINs cannot be bypassed by manual primary or identity confirmation", () => {
  const data: Record<string, Row[]> = tables();
  data.credentials = [{ resident_id: 1, type: "pin", pin_value: "1111" }, { resident_id: 2, type: "pin", pin_value: "2222" }];
  const plan = planLocal(group, data, [site], 1, { identityConfirmed: true, reason: "reviewed" });
  assert.ok(plan.blockers.some(b => b.startsWith("MULTIPLE_PINS_UNSUPPORTED")));
  assert.equal(plan.eligibleHigh, false);
});
test("contact conflicts require explicit retained-primary resolution and keep alternatives", () => {
  const data = tables(); data.residents[1]!.email = "other@example.test";
  data.residents.forEach(r => r.phone = "5551" as any);
  assert.ok(planLocal(group, data, [site], 1).conflicts.some(c => c.startsWith("FIELD:email")));
  const plan = planLocal(group, data, [site], 1, { reason: "Retain contact, archive alternatives in provenance", retainPrimaryFields: ["email"] });
  assert.deepEqual(plan.conflicts, []);
  assert.equal(plan.residents[1]!.email, "other@example.test");
  assert.equal(plan.eligibleHigh, false);
});
test("skip, not-duplicate, mixed confidence, archived and expired residents never qualify for HIGH bulk", () => {
  assert.equal(planLocal({ ...group, disposition: "skip" }, tables(), [site], 1).eligibleHigh, false);
  assert.equal(planLocal({ ...group, disposition: "not_duplicate" }, tables(), [site], 1).eligibleHigh, false);
  assert.equal(planLocal({ ...group, rows: [group.rows[0]!, { ...group.rows[1]!, confidence: "MEDIUM" }] }, tables(), [site], 1).eligibleHigh, false);
  for (const change of [{ archived_at: "2020-01-01" }, { lease_expires_at: "2020-01-01" }]) {
    const data = tables(); Object.assign(data.residents[1]!, change);
    assert.equal(planLocal(group, data, [site], 1).eligibleHigh, false);
  }
});
test("same-site multiple remote users and incomplete inventory remain explicit blockers", () => {
  const multiple = { ...site, accounts: [...site.accounts, { residentId: 2, remoteUserId: "another" }] };
  assert.ok(planLocal(group, tables(), [multiple], 1).blockers.some(b => b.startsWith("MULTIPLE_REMOTE_USERS")));
  assert.ok(planLocal(group, tables(), [{ ...site, status: "unknown", detail: "Timeout" }], null).blockers.some(b => b.includes("Timeout")));
});
test("mobile/EZ capabilities cannot be silently dropped", () => {
  const data: Record<string, Row[]> = tables();
  data.credentials = [{ resident_id: 2, id: 1, type: "mobile_app" }];
  data.vehicles = [{ resident_id: 2, id: 1, license_plate: "TEST1", rfid_tag: "EZ1" }];
  const plan = planLocal(group, data, [site], 1);
  assert.ok(plan.blockers.some(b => b.startsWith("MOBILE_TRANSFER_UNSUPPORTED")));
  assert.ok(plan.blockers.some(b => b.startsWith("EZ_TOLL_TAG_UNSUPPORTED")));
  assert.equal(plan.moves.length, 2);
});
test("snapshot fingerprints ignore key order but detect membership and credential changes", () => {
  assert.equal(fingerprint({ a: 1, b: 2 }), fingerprint({ b: 2, a: 1 }));
  assert.notEqual(fingerprint({ credential: "1111" }), fingerprint({ credential: "2222" }));
  assert.notEqual(fingerprint([1, 2]), fingerprint([1, 3]));
});
test("execution requires a current actor-bound review and verified persistent backup", () => {
  const report = { status: "ready", expiresAt: "2030-01-01", reviewHash: fingerprint("review-token"), reviewActor: 7,
    backup: { status: "verified", reference: "private-backup" } };
  const clock = new Date("2029-01-01").getTime();
  assert.equal(executionBlocker(report, 7, "review-token", clock), null);
  assert.match(executionBlocker(report, 8, "review-token", clock)!, /this staff/);
  assert.match(executionBlocker(report, 7, "wrong-token", clock)!, /review/);
  assert.match(executionBlocker({ ...report, expiresAt: "2028-01-01" }, 7, "review-token", clock)!, /expired/);
  for (const status of ["not_started", "running", "failed"])
    assert.match(executionBlocker({ ...report, backup: { status } }, 7, "review-token", clock)!, /backup/);
  assert.match(executionBlocker({ ...report, status: "planning" }, 7, "review-token", clock)!, /complete/);
});
test("uploaded fields changed after import remain visible and block stale candidate identities", () => {
  const stale = { ...group, rows: [{ ...group.rows[0]!, source: { first_name: "Former" } }, group.rows[1]!] };
  assert.ok(planLocal(stale, tables(), [site], 1).blockers.some(b => b.startsWith("SOURCE_CHANGED:1")));
});
test("downloaded CSV escapes formulas and contains all review columns", () => {
  const csv = reportCsv([{ group: "=1+1", primaryId: 1, secondaryIds: [2], blockers: ["missing"] }]);
  assert.match(csv, /"'\=1\+1"/);
  assert.match(csv, /"moves","sites","conflicts","blockers"/);
});

function syntheticController() {
  let user: UnifiUser = { id: "synthetic", first_name: "Test", last_name: "Resident", pin_code: null, nfc_cards: [], license_plates: [] };
  let policies: { id: string; name: string }[] = [];
  const calls: string[] = [];
  const client = {
    getUser: async () => structuredClone(user),
    getUserAccessPoliciesStrict: async () => structuredClone(policies),
    assignPinToUser: async (_uid: string, pin: string) => { calls.push("pin"); user.pin_code = { token: pin }; },
    assignNfcToUser: async (_uid: string, token: string) => { calls.push("nfc"); user.nfc_cards!.push({ token }); },
    assignLicensePlates: async (_uid: string, plates: string[]) => { calls.push("plates"); user.license_plates = plates.map(credential => ({ credential, credential_type: "license", credential_status: "active" })); },
    assignPoliciesToUser: async (_uid: string, ids: string[]) => { calls.push("policies"); policies = ids.map(id => ({ id, name: id })); },
  } as unknown as UnifiSiteClient;
  const target = { remoteUserId: user.id, before: structuredClone(user), beforePolicies: [], policyIds: ["entitled-policy"] };
  return { client, calls, target, user: () => user, setUser: (next: UnifiUser) => { user = next; } };
}
test("remote stage checkpoints before writes and requires credential/policy readback before return", async () => {
  const fake = syntheticController();
  const result = await applyMergeRemoteTarget(fake.client, fake.target, { pins: ["1234"], nfc: ["ABC"], plates: ["TEST1"] }, true,
    async (step, phase) => { fake.calls.push(`${phase}:${step}`); });
  assert.deepEqual(fake.calls, ["before:pin", "pin", "returned:pin", "before:nfc", "nfc", "returned:nfc",
    "before:plates", "plates", "returned:plates", "before:policies", "policies", "returned:policies"]);
  assert.equal(result.user.id, "synthetic");
  assert.equal(result.policies[0]?.id, "entitled-policy");
  assert.equal(confirmsMergeCredentials(fake.user(), { pins: ["1234"], nfc: ["ABC"], plates: ["TEST1"] }), true);
});
test("durable checkpoint failure prevents every controller mutation", async () => {
  const fake = syntheticController();
  await assert.rejects(applyMergeRemoteTarget(fake.client, fake.target, { pins: ["1234"], nfc: [], plates: [] }, true, async () => { throw new Error("Durability unavailable"); }), /Durability/);
  assert.deepEqual(fake.calls, []);
});
test("stale remote evidence aborts without a write", async () => {
  const fake = syntheticController(); fake.setUser({ ...fake.user(), first_name: "Changed" });
  await assert.rejects(applyMergeRemoteTarget(fake.client, fake.target, { pins: ["1234"], nfc: [], plates: [] }, true, async () => {}), /changed/);
  assert.deepEqual(fake.calls, []);
});
test("timeout after a remote write leaves recovery read-only and unconfirmed, not successful", async () => {
  const fake = syntheticController(); const assign = fake.client.assignPinToUser;
  fake.client.assignPinToUser = async (...args) => { await assign(...args); throw new Error("Timeout"); };
  await assert.rejects(applyMergeRemoteTarget(fake.client, fake.target, { pins: ["1234"], nfc: [], plates: [] }, true, async () => {}), /Timeout/);
  await assert.rejects(applyMergeRemoteTarget(fake.client, fake.target, { pins: ["1234"], nfc: [], plates: [] }, false, async () => {}), /Recovery readback incomplete/);
  assert.deepEqual(fake.calls, ["pin"]);
});
test("restart can confirm successful prior writes without repeating credential transfers", async () => {
  const fake = syntheticController(); const credentials = { pins: ["1234"], nfc: [], plates: [] };
  await applyMergeRemoteTarget(fake.client, fake.target, credentials, true, async () => {});
  fake.calls.length = 0;
  await applyMergeRemoteTarget(fake.client, fake.target, credentials, false, async () => { throw new Error("Must not write"); });
  assert.deepEqual(fake.calls, []);
});
test("controller SUCCESS without supported readback is not success", async () => {
  const fake = syntheticController();
  fake.client.assignPinToUser = async () => "assigned" as const;
  await assert.rejects(applyMergeRemoteTarget(fake.client, fake.target, { pins: ["1234"], nfc: [], plates: [] }, true, async () => {}), /not confirmed/);
});
test("accepted credentials without the required policy cannot complete a gate", async () => {
  const fake = syntheticController();
  fake.client.assignPoliciesToUser = async () => {};
  await assert.rejects(applyMergeRemoteTarget(fake.client, fake.target, { pins: ["1234"], nfc: [], plates: [] }, true, async () => {}), /not confirmed/);
});
test("readback rejects loss of previously existing remote-only NFC", async () => {
  const fake = syntheticController();
  fake.setUser({ ...fake.user(), nfc_cards: [{ token: "OLD" }] });
  fake.target.before = structuredClone(fake.user());
  fake.client.assignNfcToUser = async (_uid, token) => { fake.setUser({ ...fake.user(), nfc_cards: [{ token }] }); };
  await assert.rejects(applyMergeRemoteTarget(fake.client, fake.target, { pins: [], nfc: ["NEW"], plates: [] }, true, async () => {}), /Remote-only NFC/);
});
test("readback rejects loss of previously existing remote-only plates", async () => {
  const fake = syntheticController();
  fake.setUser({ ...fake.user(), license_plates: [{ credential: "OLD1", credential_type: "license", credential_status: "active" }] });
  fake.target.before = structuredClone(fake.user());
  await assert.rejects(applyMergeRemoteTarget(fake.client, fake.target, { pins: [], nfc: [], plates: ["NEW1"] }, true, async () => {}), /Remote-only plate/);
});
test("partial site success cannot imply the next site succeeded", async () => {
  const first = syntheticController(); const second = syntheticController();
  await applyMergeRemoteTarget(first.client, first.target, { pins: [], nfc: [], plates: [] }, true, async () => {});
  second.client.getUser = async () => { throw new Error("Site unavailable"); };
  await assert.rejects(applyMergeRemoteTarget(second.client, second.target, { pins: [], nfc: [], plates: [] }, true, async () => {}), /unavailable/);
  assert.deepEqual(second.calls, []);
});