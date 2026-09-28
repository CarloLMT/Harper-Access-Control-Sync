import { test } from "node:test";
import assert from "node:assert/strict";
import { projectImportCredentialInventory, projectListedImportUsers } from "./unifi-import-inventory";
import { ImportPreviewJobCache } from "./import-preview-job";
import type { UnifiUser } from "./unifi";

const base: UnifiUser = { id: "abc", first_name: "Test", last_name: "Person" };

test("omitted fields are unavailable; explicit empty inventories are confirmed empty", () => {
  assert.deepEqual(projectImportCredentialInventory(base), {
    nfcTokens: null, pinToken: null, pinAvailable: false,
    touchPassId: null, touchPassStatus: null, touchPassAvailable: false,
    licensePlates: null, inactiveLicensePlates: null,
  });
  const empty = { ...base, nfc_cards: [], pin_code: null, touch_pass: null, license_plates: [] };
  assert.deepEqual(projectImportCredentialInventory(empty).licensePlates, []);
});

test("projects actual credentials without losing leading zeros and separates inactive plates", () => {
  const user: UnifiUser = { ...base, nfc_cards: [{ token: "00AABB" }],
    pin_code: { token: "0042" }, touch_pass: { id: "touch-id", status: "ACTIVE" },
    license_plates: [
      { credential: "ABC123", credential_type: "license", credential_status: "active" },
      { credential: "OLD001", credential_type: "license", credential_status: "deactivate" },
    ],
  };
  assert.deepEqual(projectImportCredentialInventory(user), {
    nfcTokens: ["00AABB"], pinToken: "0042", pinAvailable: true,
    touchPassId: "touch-id", touchPassStatus: "ACTIVE", touchPassAvailable: true,
    licensePlates: ["ABC123"], inactiveLicensePlates: ["OLD001"],
  });
});

test("a large list scan completes after pagination, not thousands of missing-field detail reads", async () => {
  const listed = Array.from({ length: 3_737 }, (_, index) => ({
    ...base, id: `user-${index}`,
    ...(index === 42 ? {
      license_plates: [{ credential: "PLATE42", credential_type: "license", credential_status: "active" }],
      nfc_cards: [{ token: "00AABB" }],
      pin_code: { token: "0042" },
    } : {}),
  })) as UnifiUser[];
  const cache = new ImportPreviewJobCache<{ id: number; name: string; slug: string },
    ReturnType<typeof projectListedImportUsers>[number]>();
  let inventoryPageReads = 0;
  cache.start([{ id: 1, name: "East Gate", slug: "east" }], async (_site, progress) => {
    inventoryPageReads++;
    progress(listed.length);
    return projectListedImportUsers(listed);
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const scanned = cache.get()![0];
  assert.equal(inventoryPageReads, 1);
  assert.equal(scanned.loading, false);
  assert.equal(scanned.error, null);
  assert.equal(scanned.progressCount, 3_737);
  assert.equal(scanned.users.length, 3_737);
  assert.equal(scanned.users[0].credentialInventory.licensePlates, null);
  assert.equal(scanned.users[0].credentialInventory.pinAvailable, false);
  assert.deepEqual(scanned.users[42].credentialInventory.licensePlates, ["PLATE42"]);
  assert.equal(scanned.users[42].credentialInventory.pinToken, "0042");
});

test("malformed and non-license plate lists cannot masquerade as complete", () => {
  const projection = projectImportCredentialInventory({
    ...base, license_plates: [
      { credential: "A1", credential_type: "license", credential_status: "active" },
      { credential: "BAD", credential_type: "nfc", credential_status: "active" },
    ],
  });
  assert.equal(projection.licensePlates, null);
  assert.equal(projection.inactiveLicensePlates, null);
});