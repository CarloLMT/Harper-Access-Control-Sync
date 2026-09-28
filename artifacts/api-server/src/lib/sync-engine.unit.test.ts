import assert from "node:assert/strict";
import test from "node:test";
import { syncAndVerifyAccessPolicies } from "./sync-engine";

test("all locally assigned policies must resolve uniquely before any policy write", async () => {
  for (const inventory of [
    [{ id: "gate", name: "Gate" }],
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
    ), /missing or ambiguous.*Pool/);
    assert.equal(writes, 0);
  }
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