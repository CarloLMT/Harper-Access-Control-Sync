import assert from "node:assert/strict";
import test from "node:test";
import { LocalTableCache } from "./local-table-cache";

test("reuses rows while the fingerprint is unchanged and re-reads when it changes", async () => {
  let fingerprint = "a";
  let loads = 0;
  const cache = new LocalTableCache(async () => fingerprint, async () => { loads++; return [`rows@${fingerprint}`]; });
  assert.deepEqual(await cache.get(), ["rows@a"]);
  assert.deepEqual(await cache.get(), ["rows@a"]);
  assert.equal(loads, 1);
  fingerprint = "b";
  assert.deepEqual(await cache.get(), ["rows@b"]);
  assert.equal(loads, 2);
});

test("concurrent callers share one read", async () => {
  let loads = 0;
  const cache = new LocalTableCache(async () => "same", async () => {
    loads++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return loads;
  });
  const results = await Promise.all([cache.get(), cache.get(), cache.get(), cache.get()]);
  assert.deepEqual(results, [1, 1, 1, 1]);
  assert.equal(loads, 1);
});

test("a failed read is not cached", async () => {
  let fail = true;
  const cache = new LocalTableCache(async () => "x", async () => {
    if (fail) throw new Error("db down");
    return "ok";
  });
  await assert.rejects(cache.get(), /db down/);
  fail = false;
  assert.equal(await cache.get(), "ok");
});

test("a failed fingerprint check never returns cached rows", async () => {
  let broken = false;
  const cache = new LocalTableCache(async () => { if (broken) throw new Error("fp failed"); return "x"; }, async () => "rows");
  assert.equal(await cache.get(), "rows");
  broken = true;
  await assert.rejects(cache.get(), /fp failed/);
});
