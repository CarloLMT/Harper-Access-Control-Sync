import assert from "node:assert/strict";
import test from "node:test";
import {
  createSyncProgressTracker,
  targetedSiteSyncSucceeded,
  type SyncProgressSite,
} from "./sync-progress";

function sites(total = 2): SyncProgressSite[] {
  return [
    {
      siteId: 1,
      siteName: "East Gate",
      siteSlug: "east",
      total,
      completed: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      status: "waiting",
      currentResident: null,
      lastError: null,
    },
    {
      siteId: 2,
      siteName: "West Gate",
      siteSlug: "west",
      total,
      completed: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      status: "waiting",
      currentResident: null,
      lastError: null,
    },
  ];
}

test("advances each console independently as its resident call returns", () => {
  const progressSites = sites();
  const tracker = createSyncProgressTracker(progressSites);

  tracker.start(1, "A Resident");
  tracker.complete(10, { siteId: 1, success: true, message: "Synced" });
  assert.deepEqual(progressSites[0], {
    ...progressSites[0],
    completed: 1,
    succeeded: 1,
    status: "running",
    currentResident: null,
  });
  assert.equal(progressSites[1]?.completed, 0);

  tracker.start(2, "A Resident");
  tracker.complete(10, { siteId: 2, success: false, message: "Bridge unavailable" });
  assert.equal(progressSites[0]?.succeeded, 1);
  assert.equal(progressSites[1]?.failed, 1);
  assert.equal(progressSites[1]?.completed, 1);
  assert.equal(progressSites[1]?.lastError, "Bridge unavailable");
});

test("records prevalidation as skipped, distinct from a failed console call", () => {
  const progressSites = sites(1);
  const tracker = createSyncProgressTracker(progressSites);

  tracker.skip(10, 1, "Duplicate plate must be resolved first");
  tracker.complete(10, { siteId: 2, success: false, message: "Push failed" });

  assert.equal(progressSites[0]?.completed, 1);
  assert.equal(progressSites[0]?.skipped, 1);
  assert.equal(progressSites[0]?.failed, 0);
  assert.equal(progressSites[1]?.completed, 1);
  assert.equal(progressSites[1]?.failed, 1);
  assert.equal(progressSites[1]?.skipped, 0);
  assert.equal(progressSites[0]?.lastError, "Duplicate plate must be resolved first");
});

test("does not double-count an observer callback or later result reconciliation", () => {
  const progressSites = sites(1);
  const tracker = createSyncProgressTracker(progressSites);
  const outcome = { siteId: 1, success: true, message: "Synced" };

  tracker.complete(10, outcome);
  tracker.complete(10, outcome);
  tracker.skip(10, 1, "Should not replace the actual outcome");

  assert.equal(progressSites[0]?.completed, 1);
  assert.equal(progressSites[0]?.succeeded, 1);
  assert.equal(progressSites[0]?.failed, 0);
  assert.equal(progressSites[0]?.skipped, 0);
});

test("stopping after an in-flight resident leaves unfinished work stopped, not 100% complete", () => {
  const progressSites = sites(3);
  const tracker = createSyncProgressTracker(progressSites);

  tracker.start(1, "In Flight Resident");
  tracker.complete(10, { siteId: 1, success: true, message: "Synced" });
  tracker.start(2, "In Flight Resident");
  tracker.complete(10, { siteId: 2, success: false, message: "Returned failure" });
  tracker.finalize();

  assert.equal(progressSites[0]?.completed, 1);
  assert.equal(progressSites[1]?.completed, 1);
  assert.equal(progressSites[0]?.status, "stopped");
  assert.equal(progressSites[1]?.status, "stopped");
  assert.equal(progressSites[0]?.completed === progressSites[0]?.total, false);
  assert.equal(progressSites[1]?.completed === progressSites[1]?.total, false);
});

test("targeted single-site success is independent of an untargeted global failure", () => {
  assert.equal(
    targetedSiteSyncSucceeded(
      [1],
      [{ siteId: 1, success: true, message: "Synced" }],
    ),
    true,
  );
  assert.equal(
    targetedSiteSyncSucceeded(
      [1, 2],
      [
        { siteId: 1, success: true, message: "Synced" },
        { siteId: 2, success: false, message: "Untargeted site failure" },
      ],
    ),
    false,
  );
});