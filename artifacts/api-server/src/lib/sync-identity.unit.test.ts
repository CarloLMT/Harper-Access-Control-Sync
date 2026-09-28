import assert from "node:assert/strict";
import test from "node:test";
import { resolveSyncIdentity, syncIdentityContacts } from "./sync-identity";

const resident = { id: 1, firstName: "Alice", lastName: "Smith", email: "alice@example.test", address: null };
const user = { id: "remote", first_name: " ALICE ", last_name: "Smith", user_email: "Alice@example.test" };
test("provisioning contacts use the normalized usable secondary identity when primary is absent or placeholder", () => {
  assert.deepEqual(syncIdentityContacts({
    ...resident, email: "no@email.com", phone: "", secEmail: " Alice@Resident.test ", secPhone: "+1 (555) 123-4567",
  }), { email: "alice@resident.test", phone: "5551234567" });
});
test("same-name reuse requires corroboration, uniqueness and no other owner", () => {
  assert.equal(resolveSyncIdentity(resident, null, [user], new Map()), "remote");
  assert.throws(() => resolveSyncIdentity(resident, null, [{ ...user, user_email: "" }], new Map()), /IDENTITY_REVIEW_REQUIRED/);
  assert.throws(() => resolveSyncIdentity(resident, null, [user, { ...user, id: "second" }], new Map()), /IDENTITY_REVIEW_REQUIRED/);
  assert.throws(() => resolveSyncIdentity(resident, null, [user], new Map([["remote", [2]]])), /IDENTITY_REVIEW_REQUIRED/);
});
test("exact links cannot be stolen; a changed remote ID requires review", () => {
  assert.equal(resolveSyncIdentity(resident, "remote", [user], new Map([["remote", [1]]])), "remote");
  assert.throws(() => resolveSyncIdentity(resident, "remote", [user], new Map([["remote", [1, 2]]])), /IDENTITY_REVIEW_REQUIRED/);
  assert.throws(() => resolveSyncIdentity(resident, "old", [user], new Map()), /IDENTITY_REVIEW_REQUIRED/);
  assert.throws(() => resolveSyncIdentity(resident, "old", [], new Map()), /IDENTITY_REVIEW_REQUIRED/);
});
test("renamed accounts require unique contact; inconsistent and shared contacts block", () => {
  assert.equal(resolveSyncIdentity(resident, null, [{ ...user, last_name: "Jones" }], new Map()), "remote");
  assert.throws(() => resolveSyncIdentity({ ...resident, phone: "5551234567" }, null,
    [{ ...user, phone: "5559999999" }], new Map()), /IDENTITY_REVIEW_REQUIRED/);
  assert.throws(() => resolveSyncIdentity(resident, null,
    [user, { ...user, id: "household", first_name: "Bob" }], new Map()), /IDENTITY_REVIEW_REQUIRED/);
  assert.equal(resolveSyncIdentity(resident, null,
    [{ ...user, employee_number: "HR-1" }], new Map()), "remote");
  assert.throws(() => resolveSyncIdentity(resident, null,
    [{ ...user, employee_number: "1", user_email: "" }], new Map()), /IDENTITY_REVIEW_REQUIRED/);
  assert.equal(resolveSyncIdentity({ ...resident, phone: "5551234567" }, null,
    [{ ...user, last_name: "Jones", employee_number: "HR-1", phone: "5551234567" }], new Map()), "remote");
});