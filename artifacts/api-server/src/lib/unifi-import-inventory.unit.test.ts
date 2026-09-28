import { test } from "node:test";
import assert from "node:assert/strict";
import { inventoryNeedsDetail, projectImportCredentialInventory } from "./unifi-import-inventory";
import type { UnifiUser } from "./unifi";

const base: UnifiUser = { id: "abc", first_name: "Test", last_name: "Person" };

test("omitted fields are unavailable; explicit empty inventories are confirmed empty", () => {
  assert.equal(inventoryNeedsDetail(base), true);
  assert.deepEqual(projectImportCredentialInventory(base), {
    nfcTokens: null, pinToken: null, pinAvailable: false,
    touchPassId: null, touchPassStatus: null, touchPassAvailable: false,
    licensePlates: null, inactiveLicensePlates: null,
  });
  const empty = { ...base, nfc_cards: [], pin_code: null, touch_pass: null, license_plates: [] };
  assert.equal(inventoryNeedsDetail(empty), false);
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
  assert.equal(inventoryNeedsDetail(user), false);
  assert.deepEqual(projectImportCredentialInventory(user), {
    nfcTokens: ["00AABB"], pinToken: "0042", pinAvailable: true,
    touchPassId: "touch-id", touchPassStatus: "ACTIVE", touchPassAvailable: true,
    licensePlates: ["ABC123"], inactiveLicensePlates: ["OLD001"],
  });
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