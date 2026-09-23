import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { acquireResidentIdentityLocks } from "./resident-identity";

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
