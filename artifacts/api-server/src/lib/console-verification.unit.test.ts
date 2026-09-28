import assert from "node:assert/strict";
import test from "node:test";
import { fetchStrictUserInventory } from "./unifi";
import {
  assessVerificationPolicy,
  resolveVerificationIdentity,
  shouldQueueReconciliation,
} from "./console-verification";

test("reconciliation queues only unchanged eligible exact links from complete scans", () => {
  const input = { complete: true, status: "missing" as const, storedUserId: "remote", eligible: true, unchanged: true };
  assert.equal(shouldQueueReconciliation(input), true);
  assert.equal(shouldQueueReconciliation({ ...input, complete: false }), false);
  assert.equal(shouldQueueReconciliation({ ...input, eligible: false }), false);
  assert.equal(shouldQueueReconciliation({ ...input, unchanged: false }), false);
  assert.equal(shouldQueueReconciliation({ ...input, storedUserId: null }), false);
  for (const status of ["unknown", "identity_unmatched", "pending_changes", "verified"] as const) {
    assert.equal(shouldQueueReconciliation({ ...input, status }), false);
  }
  assert.equal(shouldQueueReconciliation({ ...input, status: "policy_mismatch" }), true);
});

test("every required site policy must be assigned", () => {
  assert.equal(assessVerificationPolicy(
    [{ id: "one", name: "One" }, { id: "two", name: "Two" }],
    [{ id: "one", name: "One" }],
  ).status, "policy_mismatch");
});

// These unit tests use in-memory mocked page payloads only; they never construct
// a controller client or issue an HTTP request.
test("slow gate pages stay at 25 users, retry late timeouts, and retain every user", async () => {
  const requests: Array<[number, number]> = [];
  const delays: number[] = [];
  let lateAttempts = 0;
  const users = await fetchStrictUserInventory(async (page, size) => {
    requests.push([page, size]);
    if (page === 38 && ++lateAttempts < 3) throw new Error("504 Controller timed out");
    const offset = (page - 1) * size;
    return { total: 953, data: Array.from({ length: Math.min(size, 953 - offset) },
      (_, i) => ({ id: `u-${offset + i}`, first_name: "", last_name: "" })) };
  }, undefined, ms => { delays.push(ms); },
  { pageSize: 25, retryDelaysMs: [5000, 10000], interPageDelayMs: 750 });
  assert.equal(users.length, 953);
  assert.equal(new Set(users.map(u => u.id)).size, 953);
  assert.equal(users[952].id, "u-952");
  assert.ok(requests.every(([, size]) => size === 25));
  assert.equal(requests.filter(([page]) => page === 38).length, 3);
  assert.equal(delays.filter(ms => ms === 750).length, 38);
  assert.deepEqual(delays.filter(ms => ms !== 750), [5000, 10000]);
});

test("slow gate inventories still reject truncation and persistent late timeouts", async () => {
  await assert.rejects(() => fetchStrictUserInventory(async () => ({
    total: 30, data: [{ id: "u-0" }],
  }), undefined, () => {}, { pageSize: 25 }), /Truncated/);
  let failures = 0;
  await assert.rejects(() => fetchStrictUserInventory(async page => {
    if (page === 2) { failures++; throw new Error("504 Controller timed out"); }
    return { data: Array.from({ length: 25 }, (_, i) => ({ id: `u-${i}` })) };
  }, undefined, () => {}, { pageSize: 25 }), /Controller timed out/);
  assert.equal(failures, 3);
});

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

test("strict inventory retains earlier totals when later pages omit them", async () => {
  await assert.rejects(fetchStrictUserInventory(async (page) => page === 1
    ? { total: 205, data: Array.from({ length: 100 }, (_, i) => ({ id: `u-${i}` })) }
    : { data: [] }), /Truncated/);
});

test("strict inventory refuses a changing total rather than declaring premature completeness", async () => {
  await assert.rejects(fetchStrictUserInventory(async (page) => ({
    total: page === 1 ? 300 : 200,
    data: Array.from({ length: 100 }, (_, i) => ({ id: `u-${page}-${i}` })),
  })), /total changed/);
});

test("strict import inventory retries the same timed-out page twice with production backoff", async () => {
  const requests: number[] = [];
  const delays: number[] = [];
  const attempts = new Map<number, number>();
  const users = await fetchStrictUserInventory(async (page) => {
    requests.push(page);
    const attempt = (attempts.get(page) ?? 0) + 1;
    attempts.set(page, attempt);
    if (page === 2 && attempt < 3) throw new Error(attempt === 1 ? "504 Controller timed out" : "request timeout");
    return { total: 101, data: Array.from({ length: page === 1 ? 100 : 1 }, (_, index) => ({
      id: `u-${(page - 1) * 100 + index}`, first_name: "", last_name: "",
    })) };
  }, undefined, async (milliseconds) => { delays.push(milliseconds); });
  assert.deepEqual(requests, [1, 2, 2, 2]);
  assert.deepEqual(delays, [2_000, 4_000]);
  assert.equal(users.length, 101);
});

test("strict import inventory fails closed after three timed-out attempts", async () => {
  let attempts = 0;
  const delays: number[] = [];
  await assert.rejects(() => fetchStrictUserInventory(async () => {
    attempts++;
    const error = new Error("request aborted");
    error.name = "AbortError";
    throw error;
  }, undefined, async (milliseconds) => { delays.push(milliseconds); }), /request aborted/);
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [2_000, 4_000]);
});

test("strict import inventory does not retry permanent errors or malformed inventories", async () => {
  let permanentAttempts = 0;
  await assert.rejects(() => fetchStrictUserInventory(async () => {
    permanentAttempts++;
    throw new Error("401 Unauthorized");
  }, undefined, async () => assert.fail("permanent errors must not be delayed")), /401 Unauthorized/);
  assert.equal(permanentAttempts, 1);

  let malformedAttempts = 0;
  await assert.rejects(() => fetchStrictUserInventory(async () => {
    malformedAttempts++;
    return { data: "not-an-array" };
  }, undefined, async () => assert.fail("malformed inventories must not be delayed")), /Malformed UniFi user inventory page/);
  assert.equal(malformedAttempts, 1);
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