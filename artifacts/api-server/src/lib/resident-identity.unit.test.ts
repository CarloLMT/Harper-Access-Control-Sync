import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { acquireResidentIdentityLocks, matchesResidentIdentity, normalizeResidentName, assertResidentIdentityAvailable } from "./resident-identity";

async function captureLocks(candidates: Parameters<typeof acquireResidentIdentityLocks>[1]) {
  const queries: ReturnType<PgDialect["sqlToQuery"]>[] = [];
  const tx = { execute: async (query: SQL) => {
    queries.push(new PgDialect().sqlToQuery(query));
  } } as unknown as Parameters<typeof acquireResidentIdentityLocks>[0];
  await acquireResidentIdentityLocks(tx, candidates);
  return queries;
}

test("identity locks bind one PostgreSQL array, not a SQL tuple", async () => {
  const [query] = await captureLocks([
    { email: " B@example.test ", address: "12 A" },
    { email: "a@example.test", address: "12-A" },
    { email: "B@example.test", address: "" },
  ]);
  assert.match(query.sql, /unnest\(\$1::text\[\]\)/);
  assert.deepEqual(query.params, [["address:12a", "email:a@example.test", "email:b@example.test"]]);
  assert.match(query.sql, /ORDER BY lock_key/);
});

test("large imports keep one array parameter and one round trip", async () => {
  const queries = await captureLocks(Array.from({ length: 3898 }, (_, i) => ({
    email: `resident${i}@example.test`, address: "",
  })));
  assert.equal(queries.length, 1);
  assert.equal(queries[0].params.length, 1);
  assert.equal((queries[0].params[0] as string[]).length, 3898);
});

test("empty identities do not issue a lock query", async () => {
  assert.deepEqual(await captureLocks([{ email: " ", address: "" }]), []);
});

test("name normalization preserves word boundaries and collapses whitespace", () => {
  assert.equal(normalizeResidentName("  ALIce  Ann ", " SMITH "), "alice ann smith");
  assert.notEqual(normalizeResidentName("Ann", "Able"), normalizeResidentName("Anna", "Ble"));
});

test("matching identity requires normalized name plus a nonempty contact", () => {
  const resident = { firstName: " Alice ", lastName: "SMITH", address: null, phone: "+1 (407) 555-0190" };
  assert.equal(matchesResidentIdentity(resident, { ...resident, phone: "4075550190" }), true);
  assert.equal(matchesResidentIdentity(resident, { ...resident, phone: "4075550191" }), false);
  assert.equal(matchesResidentIdentity(resident, { ...resident, firstName: "Bob" }), false);
  assert.equal(matchesResidentIdentity({ ...resident, phone: "" }, { ...resident, phone: "" }), false);
});

test("phone-only identities acquire a deterministic lock", async () => {
  const [query] = await captureLocks([{ address: "", phone: "+1 (407) 555-0190" }]);
  assert.deepEqual(query.params, [["phone:4075550190"]]);
});

test("phone duplicate is blocked without an address; public errors contain no existing details", async () => {
  const tx = { execute: async () => ({ rows: [] }), select: () => ({ from: () => ({ where: async () => [
    { id: 99, firstName: "Alice", lastName: "Smith", phone: "4075550190", address: "Private Street", unitNumber: "", email: "" },
  ] }) }) } as unknown as Parameters<typeof assertResidentIdentityAvailable>[0];
  await assert.rejects(() => assertResidentIdentityAvailable(tx, [
    { firstName: " alice ", lastName: "SMITH", address: "", phone: "+1 407 555 0190" },
  ]), (error: Error) => /existing resident record/i.test(error.message) && !/99|Private Street/.test(error.message));
  let called = false;
  await assertResidentIdentityAvailable(tx, [
    { residentId: 1, firstName: "Alice", lastName: "Smith", address: "", phone: "4075550190" },
  ], { areDistinctResidents: async (_tx, a, b) => { called = true; assert.deepEqual([a, b], [1, 99]); return true; } });
  assert.equal(called, true);
});

test("persistent distinct-pair adapter is used only for persisted identities", async () => {
  let pairReads = 0;
  const tx = {
    execute: async (query: SQL) => {
      const compiled = new PgDialect().sqlToQuery(query);
      if (compiled.sql.includes("duplicate_distinct_pairs")) {
        pairReads++;
        assert.deepEqual(compiled.params, [1, 99]);
        return { rows: [{ "?column?": 1 }] };
      }
      return { rows: [] };
    },
    select: () => ({ from: () => ({ where: async () => [
      { id: 99, firstName: "Alice", lastName: "Smith", phone: "4075550190", address: "", unitNumber: "", email: "", role: "resident" },
    ] }) }),
  } as unknown as Parameters<typeof assertResidentIdentityAvailable>[0];
  const candidate = { firstName: "Alice", lastName: "Smith", address: "", phone: "4075550190" };
  await assertResidentIdentityAvailable(tx, [{ ...candidate, residentId: 1 }]);
  assert.equal(pairReads, 1);
  await assert.rejects(() => assertResidentIdentityAvailable(tx, [candidate]), /existing resident record/i);
  assert.equal(pairReads, 1);
});

test("merge-locked persisted identity cannot be edited through the guard", async () => {
  const tx = {
    execute: async (query: SQL) => ({
      rows: new PgDialect().sqlToQuery(query).sql.includes("duplicate_resident_locks") ? [{ resident_id: 1 }] : [],
    }),
    select: () => assert.fail("locked identities must fail before availability reads"),
  } as unknown as Parameters<typeof assertResidentIdentityAvailable>[0];
  await assert.rejects(() => assertResidentIdentityAvailable(tx, [{
    residentId: 1, firstName: "A", lastName: "B", address: "",
  }]), /locked by a reviewed duplicate merge/);
});
