import assert from "node:assert/strict";
import test from "node:test";
import { resolveSyncIdentity } from "./sync-identity";

const resident = { id: 1, firstName: "Alice", lastName: "Smith", email: "alice@example.test", address: null };
const user = { id: "remote", first_name: " ALICE ", last_name: "Smith", user_email: "Alice@example.test" };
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
  assert.equal(resolveSyncIdentity(resident, "old", [], new Map()), null);
});