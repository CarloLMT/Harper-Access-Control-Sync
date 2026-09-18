import assert from "node:assert/strict";
import test from "node:test";
import {
  createSyncSessionReport,
  finalizeSyncSessionReport,
  recordSyncSessionAttempt,
  recordSyncSessionNotAttempted,
  selectFailedSyncSessionResults,
  summarizeSyncSessionReport,
} from "./sync-session-report";

const residents = [
  { id: 1, firstName: "First", lastName: "Failure" },
  { id: 2, firstName: "Second", lastName: "Success" },
  { id: 3, firstName: "Third", lastName: "Blocked" },
];

test("an individual failure is followed by a separately recorded success", async () => {
  const report = createSyncSessionReport(residents);
  const pushed: number[] = [];
  const attempt = async (residentId: number, succeeds: boolean) => {
    pushed.push(residentId);
    recordSyncSessionAttempt(report, residentId, succeeds, succeeds ? null : "console rejected", [{
      siteId: 10,
      siteName: "East Gate",
      siteSlug: "east-gate-nvr",
      success: succeeds,
      unifiUserId: succeeds ? "u-2" : null,
      message: succeeds ? "verified" : "console rejected",
    }]);
  };
  await attempt(1, false);
  await attempt(2, true);
  assert.deepEqual(pushed, [1, 2]);
  assert.deepEqual(report.results.slice(0, 2).map((result) => result.status), ["failed", "passed"]);
  assert.deepEqual(summarizeSyncSessionReport(report), {
    total: 3, completed: 2, succeeded: 1, failed: 1, notAttempted: 0,
  });
});

test("blocked recheck is not attempted and later residents can still be pushed", async () => {
  const report = createSyncSessionReport(residents);
  const pushed: number[] = [];
  recordSyncSessionNotAttempted(report, 1, "Tenant lease has expired");
  pushed.push(2);
  recordSyncSessionAttempt(report, 2, true, null, []);
  assert.deepEqual(pushed, [2]);
  assert.equal(report.results[0]?.status, "not_attempted");
  assert.equal(report.results[1]?.status, "passed");
});

test("stop marks every remaining pending resident not attempted", () => {
  const report = createSyncSessionReport(residents);
  recordSyncSessionAttempt(report, 1, true, null, []);
  finalizeSyncSessionReport(report, "Not attempted because staff stopped the sync");
  assert.deepEqual(report.results.map((result) => result.status), [
    "passed", "not_attempted", "not_attempted",
  ]);
  assert.equal(summarizeSyncSessionReport(report).notAttempted, 2);
});

test("separate retry sessions never mutate an earlier saved report", () => {
  const first = createSyncSessionReport(residents.slice(0, 1));
  recordSyncSessionAttempt(first, 1, false, "first failure", []);
  const savedFirst = structuredClone(first);
  const retry = createSyncSessionReport(residents.slice(0, 1));
  recordSyncSessionAttempt(retry, 1, true, null, []);
  assert.equal(savedFirst.results[0]?.status, "failed");
  assert.equal(retry.results[0]?.status, "passed");
});

test("saved retry accepts only failed members and never broadens successful sites", () => {
  const report = createSyncSessionReport(residents.slice(0, 2));
  recordSyncSessionAttempt(report, 1, false, "East failed", [
    { siteId: 10, siteName: "East", siteSlug: "east", success: false, unifiUserId: null, message: "failed" },
    { siteId: 20, siteName: "West", siteSlug: "west", success: true, unifiUserId: "w", message: "ok" },
  ]);
  recordSyncSessionAttempt(report, 2, true, null, []);

  const selected = selectFailedSyncSessionResults(report, ["east", "west"], [1]);
  assert.ok(!("error" in selected));
  assert.deepEqual(selected.targetSiteSlugsByResidentId.get(1), ["east"]);

  const passed = selectFailedSyncSessionResults(report, ["east", "west"], [2]);
  assert.deepEqual(passed, {
    error: "Only failed residents from this sync session can be retried",
    residentIds: [2],
  });
  const nonmember = selectFailedSyncSessionResults(report, ["east", "west"], [99]);
  assert.deepEqual(nonmember, {
    error: "Selection contains residents outside this sync session",
    residentIds: [99],
  });
});

test("retry-of-retry retains each resident's original intended site subset", () => {
  const firstRetry = createSyncSessionReport(residents.slice(0, 2), {
    retryOf: "source",
    targetSiteSlugsByResidentId: new Map([[1, ["east"]], [2, ["west"]]]),
  });
  recordSyncSessionAttempt(firstRetry, 1, false, "East failed again", [
    { siteId: 10, siteName: "East", siteSlug: "east", success: false, unifiUserId: null, message: "failed" },
  ]);
  recordSyncSessionAttempt(firstRetry, 2, false, "West failed again", [
    { siteId: 20, siteName: "West", siteSlug: "west", success: false, unifiUserId: null, message: "failed" },
  ]);

  const secondRetry = selectFailedSyncSessionResults(firstRetry, ["east", "west"], [1, 2]);
  assert.ok(!("error" in secondRetry));
  assert.deepEqual(secondRetry.targetSiteSlugsByResidentId.get(1), ["east"]);
  assert.deepEqual(secondRetry.targetSiteSlugsByResidentId.get(2), ["west"]);
  assert.equal("targetSiteSlugsByResidentId" in firstRetry, false);
});

test("persisted row provenance cannot expand beyond the session site set", () => {
  const report = createSyncSessionReport(residents.slice(0, 1), {
    targetSiteSlugsByResidentId: new Map([[1, ["east", "injected-site"]]]),
  });
  recordSyncSessionAttempt(report, 1, false, "failed", []);
  const retry = selectFailedSyncSessionResults(report, ["east"], [1]);
  assert.ok(!("error" in retry));
  assert.deepEqual(retry.targetSiteSlugsByResidentId.get(1), ["east"]);
});