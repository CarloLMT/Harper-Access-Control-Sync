import assert from "node:assert/strict";
import test from "node:test";
import { confirmsAcceptedHashedPin, mapWithConcurrency, syncAndVerifyAccessPolicies } from "./sync-engine";

test("ambiguous assigned names and no site matches block before any policy write", async () => {
  for (const inventory of [
    [{ id: "other", name: "Other" }],
    [{ id: "gate", name: "Gate" }, { id: "pool1", name: "Pool" }, { id: "pool2", name: " pool " }],
  ]) {
    let writes = 0;
    const client = {
      fetchPoliciesStrict: async () => inventory,
      assignPoliciesToUser: async () => { writes++; },
    };
    await assert.rejects(syncAndVerifyAccessPolicies(
      client as never, "user", { name: "Synthetic", slug: "synthetic" } as never,
      ["Gate", "Pool"].map((name) => ({ policy: { name, unifiPolicyId: null } })),
      {} as never,
    ), /ambiguous.*Pool|No locally assigned access policy matched/);
    assert.equal(writes, 0);
  }
});

test("each site assigns only its own matching policies using that site's IDs", async () => {
  const names = ["East Gate", "West Gate", "Pool Barn", "Palmetto"];
  const rows = names.map((name) => ({ policy: { name, unifiPolicyId: "foreign-id" } }));
  for (const [index, name] of names.entries()) {
    const policies = [{ id: `site-${index}`, name: ` ${name.toUpperCase()} ` }];
    let assigned: string[] = [];
    let verified = false;
    await syncAndVerifyAccessPolicies({
      fetchPoliciesStrict: async () => policies,
      assignPoliciesToUser: async (_id: string, ids: string[]) => { assigned = ids; },
      getUserAccessPoliciesStrict: async () => { verified = true; return policies; },
    } as never, "user", { name, slug: `site-${index}` } as never, rows,
    { info: () => {} } as never);
    assert.deepEqual(assigned, [`site-${index}`]);
    assert.equal(verified, true);
  }
});

test("no local assignments or failed inventory never writes policies", async () => {
  let writes = 0;
  const client = {
    fetchPoliciesStrict: async () => { throw new Error("Incomplete inventory"); },
    assignPoliciesToUser: async () => { writes++; },
  };
  for (const rows of [[], [{ policy: { name: "Gate", unifiPolicyId: null } }]]) {
    await assert.rejects(syncAndVerifyAccessPolicies(
      client as never, "user", { name: "Synthetic", slug: "synthetic" } as never,
      rows, {} as never,
    ), /No access policies|Incomplete inventory/);
  }
  assert.equal(writes, 0);
});

test("unconfirmed assignment is not reported as synced", async () => {
  await assert.rejects(syncAndVerifyAccessPolicies({
    fetchPoliciesStrict: async () => [{ id: "gate", name: "Gate" }],
    assignPoliciesToUser: async () => {},
    getUserAccessPoliciesStrict: async () => { throw new Error("Verification unavailable"); },
  } as never, "user", { name: "Synthetic", slug: "synthetic" } as never,
  [{ policy: { name: "Gate", unifiPolicyId: null } }],
  {} as never), /Verification unavailable/);
});

test("partial read-back remains a failure after bounded verification retries", async () => {
  let reads = 0;
  let writes = 0;
  const policies = [{ id: "gate", name: "Gate" }, { id: "pool", name: "Pool" }];
  await assert.rejects(syncAndVerifyAccessPolicies({
    fetchPoliciesStrict: async () => policies,
    assignPoliciesToUser: async () => { writes++; },
    getUserAccessPoliciesStrict: async () => { reads++; return [policies[0]]; },
  } as never, "user", { name: "Synthetic", slug: "synthetic" } as never,
  policies.map(({ name }) => ({ policy: { name, unifiPolicyId: null } })),
  { warn: () => {} } as never), /did not confirm access policies: Pool/);
  assert.equal(reads, 3);
  assert.equal(writes, 1);
});

test("rejected policy assignment cannot reach successful verification", async () => {
  let reads = 0;
  await assert.rejects(syncAndVerifyAccessPolicies({
    fetchPoliciesStrict: async () => [{ id: "gate", name: "Gate" }],
    assignPoliciesToUser: async () => { throw new Error("Policy assignment rejected"); },
    getUserAccessPoliciesStrict: async () => { reads++; return []; },
  } as never, "user", { name: "Synthetic", slug: "synthetic" } as never,
  [{ policy: { name: "Gate", unifiPolicyId: null } }], {} as never),
  /Policy assignment rejected/);
  assert.equal(reads, 0);
});

test("unassigned policies never grant extra access and duplicate local assignments are deduplicated", async () => {
  let assigned: string[] = [];
  await syncAndVerifyAccessPolicies({
    fetchPoliciesStrict: async () => [
      { id: "gate", name: "Gate" },
      { id: "admin1", name: "Admin" },
      { id: "admin2", name: "Admin" },
    ],
    assignPoliciesToUser: async (_id: string, ids: string[]) => { assigned = ids; },
    getUserAccessPoliciesStrict: async () => [{ id: "gate", name: "Gate" }],
  } as never, "user", { name: "Synthetic", slug: "synthetic" } as never,
  ["Gate", " gate "].map((name) => ({ policy: { name, unifiPolicyId: "foreign" } })),
  { info: () => {} } as never);
  assert.deepEqual(assigned, ["gate"]);
});

test("complete policy assignment verifies every resolved policy", async () => {
  const policies = [{ id: "gate", name: "Gate" }, { id: "pool", name: "Pool" }];
  let assigned: string[] = [];
  await syncAndVerifyAccessPolicies({
    fetchPoliciesStrict: async () => policies,
    assignPoliciesToUser: async (_id: string, ids: string[]) => { assigned = ids; },
    getUserAccessPoliciesStrict: async () => policies,
  } as never, "user", { name: "Synthetic", slug: "synthetic" } as never,
  policies.map(({ name }) => ({ policy: { name, unifiPolicyId: null } })),
  { info: () => {} } as never);
  assert.deepEqual(assigned, ["gate", "pool"]);
});
test("hashed PIN read-back is accepted only after this sync's own successful write", () => {
  const hash = "ab".repeat(32);
  const user = { id: "u1", pin_code: { token: hash } };
  const one = [{ type: "pin" }];
  assert.equal(confirmsAcceptedHashedPin(user, "u1", "4826", new Set(["4826"]), one), true);
  assert.equal(confirmsAcceptedHashedPin(user, "u1", "4826", new Set(), one), false, "write not accepted");
  assert.equal(confirmsAcceptedHashedPin(user, "other", "4826", new Set(["4826"]), one), false, "wrong user");
  assert.equal(confirmsAcceptedHashedPin({ id: "u1", pin_code: null }, "u1", "4826", new Set(["4826"]), one), false, "no PIN set");
  assert.equal(confirmsAcceptedHashedPin({ id: "u1", pin_code: { token: "9999" } }, "u1", "4826", new Set(["4826"]), one), false, "different plain PIN");
  assert.equal(confirmsAcceptedHashedPin(user, "u1", "4826", new Set(["4826", "1111"]), [...one, ...one]), false, "two PINs may replace each other");
});

test("mapWithConcurrency keeps input order and never exceeds the limit", async () => {
  let inFlight = 0;
  let peak = 0;
  const delays = [30, 5, 20, 1, 15, 10];
  const results = await mapWithConcurrency(delays, 3, async (delay, index) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, delay));
    inFlight--;
    return index;
  });
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5]);
  assert.equal(peak, 3);
});

test("mapWithConcurrency with limit 1 is strictly sequential and handles empty input", async () => {
  let inFlight = 0;
  let peak = 0;
  await mapWithConcurrency([1, 2, 3], 1, async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 2));
    inFlight--;
  });
  assert.equal(peak, 1);
  assert.deepEqual(await mapWithConcurrency([], 4, async () => 1), []);
});

test("syncAndVerifyAccessPolicies requests the cached policy inventory", async () => {
  const seen: unknown[] = [];
  const client = {
    fetchPoliciesStrict: async (options?: unknown) => { seen.push(options); return [{ id: "gate", name: "Gate" }]; },
    assignPoliciesToUser: async () => {},
    getUserAccessPoliciesStrict: async () => [{ id: "gate", name: "Gate" }],
  };
  await syncAndVerifyAccessPolicies(
    client as never, "user", { name: "Synthetic", slug: "synthetic" } as never,
    [{ policy: { name: "Gate", unifiPolicyId: null } }], { info: () => {} } as never,
  );
  assert.deepEqual(seen, [{ cached: true }]);
});

test("only reads are retried on bridge gateway errors", async () => {
  const { isRetryableGatewayRead } = await import("./unifi");
  const e = (status: number) => new Error(`UniFi [east-gate-nvr] GET /api/v1/developer/users/u1 → ${status}: {"error":"Controller timed out"}`);
  assert.equal(isRetryableGatewayRead("GET", e(504)), true);
  assert.equal(isRetryableGatewayRead("GET", e(502)), true);
  assert.equal(isRetryableGatewayRead("GET", e(404)), false);
  for (const method of ["PUT", "POST", "DELETE"]) assert.equal(isRetryableGatewayRead(method, e(504)), false);
});
