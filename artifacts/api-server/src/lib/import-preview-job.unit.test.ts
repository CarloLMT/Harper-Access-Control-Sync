import assert from "node:assert/strict";
import test from "node:test";
import { applyImportPreviewLinks, applyImportPreviewMetadata, ImportPreviewJobCache, selectedImportPreview } from "./import-preview-job";
import { UnifiImportResolutionIndex } from "./unifi-import-resolution";

const site = { id: 1, name: "Main Gate", slug: "main" };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a selected site request scans only its target; no selection or a different site sees no inventory", async () => {
  const cache = new ImportPreviewJobCache<typeof site, string>();
  const calls: number[] = [];
  const chosen = { ...site, id: 2, name: "Second" };
  cache.start([chosen], async (target, progress) => {
    calls.push(target.id);
    progress(25);
    return ["second-user"];
  });
  await tick();
  assert.deepEqual(calls, [2]);
  assert.deepEqual(selectedImportPreview(cache.get(), undefined), []);
  assert.deepEqual(selectedImportPreview(cache.get(), 1), []);
  assert.deepEqual(selectedImportPreview(cache.get(), 2)[0].users, ["second-user"]);
});

test("preview and commit share NFC identity resolution without exposing private matching evidence", () => {
  const resident = { id: 7, firstName: "Jane", lastName: "Doe", email: "", archivedAt: null };
  const credential = { residentId: 7, type: "nfc", nfcToken: "AABBCCDD" };
  const user = {
    unifiUserId: "controller-user", firstName: "Jane", lastName: "Doe", email: "",
    nfcTokens: ["AABBCCDD"], alreadyImported: false, existingResidentId: null,
  };
  const states = [{
    siteId: 2, siteName: "Other", siteSlug: "other", users: [user],
    loading: false, queued: false, error: null, progressCount: 1,
  }];
  const preview = applyImportPreviewMetadata(states, [resident], [], [credential])[0].users[0];
  const committed = new UnifiImportResolutionIndex([resident], [], [credential])
    .resolve({ siteId: 2, unifiUserId: user.unifiUserId, firstName: user.firstName,
      lastName: user.lastName, email: user.email, nfcTokens: user.nfcTokens });
  assert.equal(preview.matchStatus, committed.status);
  assert.equal(preview.matchedResidentId, committed.residentId);
  assert.equal(Object.hasOwn(preview, "nfcTokens"), false);
});

test("bulk name proposal vetoes strong identifier, site ownership, archived and nonresident conflicts", () => {
  const resident = { id: 7, firstName: "Jane", lastName: "Doe", role: "resident", email: "", archivedAt: null as Date | null };
  const user = { unifiUserId: "account-1", firstName: "Jane", lastName: "Doe", email: "",
    nfcTokens: [] as string[], alreadyImported: false, existingResidentId: null };
  const states = [{ siteId: 1, siteName: "Main", siteSlug: "main", users: [user],
    loading: false, queued: false, error: null, progressCount: 1 }];
  const candidate = (residents = [resident], accounts: { residentId: number; siteId: number; unifiUserId: string }[] = [],
    credentials: { residentId: number; type: string; nfcToken: string }[] = []) =>
    applyImportPreviewMetadata(states, residents, accounts, credentials)[0].users[0].matchCandidates[0];
  assert.equal(candidate().bulkNameMatchSafe, true);
  assert.equal(candidate([resident], [{ residentId: 7, siteId: 1, unifiUserId: "account-2" }]).bulkNameMatchSafe, false);
  assert.equal(candidate([resident, { ...resident, id: 8, firstName: "Other" }], [],
    [{ residentId: 8, type: "nfc", nfcToken: "AABBCCDD" }]).bulkNameMatchSafe, true);
  const withConflictingCard = [{ ...user, nfcTokens: ["AABBCCDD"] }];
  const conflictStates = [{ ...states[0], users: withConflictingCard }];
  assert.equal(applyImportPreviewMetadata(conflictStates,
    [resident, { ...resident, id: 8, firstName: "Other" }], [],
    [{ residentId: 8, type: "nfc", nfcToken: "AABBCCDD" }])[0].users[0]
    .matchCandidates.find(c => c.id === 7)?.bulkNameMatchSafe, false);
  assert.equal(candidate([resident, { ...resident, id: 8, archivedAt: new Date() }]).bulkNameMatchSafe, false);
  assert.equal(candidate([resident, { ...resident, id: 8, role: "staff" }]).bulkNameMatchSafe, false);
  assert.equal(candidate([{ ...resident, email: "resident@example.com" }]).bulkNameMatchSafe, true);
  const emailConflict = [{ ...states[0], users: [{ ...user, email: "other@example.com" }] }];
  assert.equal(applyImportPreviewMetadata(emailConflict, [{ ...resident, email: "resident@example.com" }], [])[0]
    .users[0].matchCandidates[0].bulkNameMatchSafe, false);
});

test("sites scan sequentially, failures advance the queue, and retries preserve other results", async () => {
  const sites = [site, { ...site, id: 2 }, { ...site, id: 3 }];
  const calls: number[] = [];
  let finish!: (users: string[]) => void;
  const pending = new Promise<string[]>((resolve) => { finish = resolve; });
  const cache = new ImportPreviewJobCache<typeof site, string>();
  const first = cache.start(sites, async (target, progress) => {
    calls.push(target.id);
    progress(100);
    if (target.id === 1) return pending;
    if (target.id === 2) throw new Error("controller timed out");
    return ["last"];
  });
  await tick();
  assert.deepEqual(calls, [1]);
  assert.equal(first[0].queued, false);
  assert.deepEqual(cache.get()?.map((state) => state.queued), [false, true, true]);
  assert.deepEqual(cache.get(true)?.map((state) => state.loading), [true, true, true]);
  finish(["first"]);
  await tick();
  assert.deepEqual(calls, [1, 2, 3]);
  const before = cache.get()!;
  assert.deepEqual(before.map((state) => state.loading), [false, false, false]);
  assert.deepEqual(before[1].users, []);
  assert.equal(before[1].error, "controller timed out");
  let finishRetry!: (users: string[]) => void;
  const retry = new Promise<string[]>((resolve) => { finishRetry = resolve; });
  cache.start(sites, async (target) => { calls.push(target.id); return retry; }, 2);
  cache.start(sites, async () => { throw new Error("must not start duplicate"); }, 2);
  assert.deepEqual(calls, [1, 2, 3, 2]);
  assert.deepEqual(cache.get()?.[0], before[0]);
  assert.deepEqual(cache.get()?.[2], before[2]);
  finishRetry(["recovered"]);
  await tick();
  assert.deepEqual(cache.get()?.[1].users, ["recovered"]);
  assert.equal(cache.get()?.[1].error, null);
  cache.start(sites, async (target) => { calls.push(target.id); return ["refreshed"]; }, 2);
  await tick();
  assert.deepEqual(calls, [1, 2, 3, 2, 2]);
  assert.deepEqual(cache.get()?.[1].users, ["refreshed"]);
  assert.deepEqual(cache.get()?.[0], before[0]);
  assert.deepEqual(cache.get()?.[2], before[2]);
});

test("site refresh cannot start without a cached site or when the site is inactive", async () => {
  const cache = new ImportPreviewJobCache<typeof site, string>();
  assert.throws(() => cache.start([site], async () => [], 1), /No cached scan/);
  cache.start([site], async () => { throw new Error("timeout"); });
  await tick();
  assert.throws(() => cache.start([], async () => [], 1), /No cached scan/);
  assert.equal(cache.get()?.[0].error, "timeout");
});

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
  assert.equal(cache.get(true)?.[0].loading, true);

  finish(["one", "two"]);
  await tick();
  assert.deepEqual(cache.get()?.[0], {
    siteId: 1,
    siteName: "Main Gate",
    siteSlug: "main",
    users: ["one", "two"],
    error: null,
    loading: false,
    queued: false,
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

test("only explicit refresh replaces a completed job; active jobs are reused", async () => {
  let calls = 0;
  const cache = new ImportPreviewJobCache<typeof site, string>();
  cache.start([site], async () => [`run-${++calls}`]);
  await tick();

  assert.equal(cache.get(true), undefined);
  cache.start([site], async () => [`run-${++calls}`]);
  cache.start([site], async () => [`run-${++calls}`]);
  assert.equal(calls, 2);
});

test("passive reads retain completed results and do not launch scans", async () => {
  let calls = 0;
  const cache = new ImportPreviewJobCache<typeof site, string>();
  assert.equal(cache.get(), undefined);
  assert.equal(cache.get(false), undefined);
  assert.equal(calls, 0);
  cache.start([site], async () => { calls++; return ["done"]; });
  await tick();
  assert.equal(cache.get()?.[0].users[0], "done");
  for (let visit = 0; visit < 20; visit++) {
    assert.deepEqual(cache.get(false)?.[0].users, ["done"]);
  }
  assert.equal(calls, 1);
  assert.equal(cache.get(true), undefined);
  assert.equal(new ImportPreviewJobCache<typeof site, string>().get(), undefined);
});

test("cached controller users receive current local import linkage", () => {
  const cached = [{
    siteId: 1,
    siteName: "Main Gate",
    siteSlug: "main",
    loading: false,
    queued: false,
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
  );
  assert.equal(refreshed[0].users[0].alreadyImported, true);
  assert.equal(refreshed[0].users[0].existingResidentId, 42);
  assert.equal(cached[0].users[0].alreadyImported, false);
});