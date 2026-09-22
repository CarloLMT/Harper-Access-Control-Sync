import assert from "node:assert/strict";
import test from "node:test";
import { fetchStrictUserInventory } from "./unifi";
import {
  assessVerificationPolicy,
  resolveVerificationIdentity,
} from "./console-verification";

// These unit tests use in-memory mocked page payloads only; they never construct
// a controller client or issue an HTTP request.
test("strict user inventory fetches complete multi-page import inventory in 100-user pages", async () => {
  const requests: Array<[number, number]> = [];
  const users = await fetchStrictUserInventory(async (page, pageSize) => {
    requests.push([page, pageSize]);
    return {
      total: 205,
      data: Array.from({ length: page < 3 ? 100 : 5 }, (_, index) => ({
        id: `u-${(page - 1) * 100 + index}`, first_name: "", last_name: "",
      })),
    };
  });
  assert.deepEqual(requests, [[1, 100], [2, 100], [3, 100]]);
  assert.equal(users.length, 205);
  assert.equal(users[204].id, "u-204");
});

test("strict import inventory rejects a later-page timeout instead of returning earlier users", async () => {
  await assert.rejects(() => fetchStrictUserInventory(async (page) => {
    if (page === 2) throw new Error("504 Controller timed out");
    return { data: Array.from({ length: 100 }, (_, index) => ({
      id: `u-${index}`, first_name: "", last_name: "",
    })) };
  }), /504 Controller timed out/);
});

test("strict user inventory rejects a repeated page user instead of returning partial evidence", async () => {
  await assert.rejects(() => fetchStrictUserInventory(async (page) => ({
    data: page === 1
      ? Array.from({ length: 100 }, (_, index) => ({ id: `u-${index}`, first_name: "", last_name: "" }))
      : [{ id: "u-0", first_name: "", last_name: "" }],
  })), /Repeated UniFi user/);
});

test("strict user inventory rejects malformed pages", async () => {
  await assert.rejects(() => fetchStrictUserInventory(async () => ({ data: "not-an-array" })), /Malformed UniFi user inventory page/);
});

test("strict user inventory rejects HTTP-success controller error codes and total truncation", async () => {
  await assert.rejects(
    () => fetchStrictUserInventory(async () => ({ code: "CODE_SYSTEM_ERROR", data: [] })),
    /non-success code/,
  );
  await assert.rejects(
    () => fetchStrictUserInventory(async () => ({ total: 2, data: [{ id: "one", first_name: "A", last_name: "B" }] })),
    /Truncated UniFi user inventory/,
  );
});

test("strict user inventory returns only after an explicit short terminal page", async () => {
  const users = await fetchStrictUserInventory(async () => ({
    data: [{ id: "only-user", first_name: "A", last_name: "B" }],
  }));
  assert.equal(users.length, 1);
});

test("ambiguous normalized email never becomes a missing or verified identity", () => {
  const assessment = resolveVerificationIdentity(
    { id: 1, email: "Resident@Example.test" },
    null,
    [{ id: "remote-1", first_name: "A", last_name: "B", user_email: "resident@example.test" },
      { id: "remote-2", first_name: "A", last_name: "B", user_email: "resident@example.test" }],
    new Map(),
    new Map([["resident@example.test", 1]]),
  );
  assert.equal(assessment.status, "identity_unmatched");
});

test("only a target-site mapped policy explicitly assigned to the user verifies access", () => {
  assert.equal(
    assessVerificationPolicy([{ id: "site-policy", name: "Gate" }], [{ id: "other-policy", name: "Other" }]).status,
    "policy_mismatch",
  );
  assert.equal(
    assessVerificationPolicy([{ id: "site-policy", name: "Gate" }], [{ id: "site-policy", name: "Gate" }]).status,
    "verified",
  );
});

test("a missing stored ID cannot be verified through a different email-matched account", () => {
  const assessment = resolveVerificationIdentity(
    { id: 1, email: "resident@example.test" },
    "old-remote",
    [{ id: "new-remote", first_name: "A", last_name: "B", user_email: "resident@example.test" }],
    new Map([["old-remote", [1]]]),
    new Map([["resident@example.test", 1]]),
  );
  assert.equal(assessment.status, "identity_unmatched");
});