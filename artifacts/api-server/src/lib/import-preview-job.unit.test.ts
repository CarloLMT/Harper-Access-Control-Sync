import assert from "node:assert/strict";
import test from "node:test";
import { applyImportPreviewLinks, ImportPreviewJobCache } from "./import-preview-job";

const site = { id: 1, name: "Main Gate", slug: "main" };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("polls attach to one active preview scan and observe progress/completion", async () => {
  let calls = 0;
  let finish!: (users: string[]) => void;
  const scan = new Promise<string[]>((resolve) => { finish = resolve; });
  const cache = new ImportPreviewJobCache<typeof site, string>();

  const first = cache.start([site], async (_site, progress) => {
    calls++;
    progress(100);
    return scan;
  });
  await tick();
  assert.equal(first[0].loading, true);
  assert.equal(cache.get()?.[0].progressCount, 100);

  cache.start([site], async () => {
    calls++;
    return [];
  });
  assert.equal(calls, 1);

  finish(["one", "two"]);
  await tick();
  assert.deepEqual(cache.get()?.[0], {
    siteId: 1,
    siteName: "Main Gate",
    siteSlug: "main",
    users: ["one", "two"],
    error: null,
    loading: false,
    progressCount: 2,
  });
});

test("failed strict scans expose an error and no partial users", async () => {
  const cache = new ImportPreviewJobCache<typeof site, string>();
  cache.start([site], async (_site, progress) => {
    progress(100);
    throw new Error("controller timed out");
  });
  await tick();
  const result = cache.get();
  assert.equal(result?.[0].loading, false);
  assert.equal(result?.[0].error, "controller timed out");
  assert.deepEqual(result?.[0].users, []);
});

test("refresh replaces an expired/completed job but never an active job", async () => {
  let calls = 0;
  const cache = new ImportPreviewJobCache<typeof site, string>();
  cache.start([site], async () => [`run-${++calls}`]);
  await tick();

  assert.equal(cache.get(true), undefined);
  cache.start([site], async () => [`run-${++calls}`]);
  cache.start([site], async () => [`run-${++calls}`]);
  assert.equal(calls, 2);
});

test("completed preview cache expires after its bounded lifetime", async () => {
  let now = 1_000;
  const cache = new ImportPreviewJobCache<typeof site, string>(500, () => now);
  cache.start([site], async () => ["done"]);
  await tick();
  assert.equal(cache.get()?.[0].users[0], "done");

  now = 1_501;
  assert.equal(cache.get(), undefined);
});

test("cached controller users receive current local import linkage", () => {
  const cached = [{
    siteId: 1,
    siteName: "Main Gate",
    siteSlug: "main",
    loading: false,
    progressCount: 1,
    error: null,
    users: [{
      unifiUserId: "user-1",
      alreadyImported: false,
      existingResidentId: null,
    }],
  }];

  const refreshed = applyImportPreviewLinks(
    cached,
    new Map([[1, new Map([["user-1", 42]])]]),
    new Set(),
  );
  assert.equal(refreshed[0].users[0].alreadyImported, true);
  assert.equal(refreshed[0].users[0].existingResidentId, 42);
  assert.equal(cached[0].users[0].alreadyImported, false);
});