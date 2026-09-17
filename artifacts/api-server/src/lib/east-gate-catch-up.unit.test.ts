import assert from "node:assert/strict";
import test from "node:test";
import {
  EAST_GATE_SLUG,
  ExclusiveStartGuard,
  eastGateCatchUpBlockedReason,
  recordCatchUpRecheckSkip,
  validateEastGateCatchUpSelection,
} from "./east-gate-catch-up";

test("catch-up selection is narrow and explicit", () => {
  assert.deepEqual(
    validateEastGateCatchUpSelection([12, 34], false, [EAST_GATE_SLUG]),
    { residentIds: [12, 34] },
  );
  for (const ids of [undefined, [], [1, 1], [1, "2"], [1, 2, 3, 4, 5, 6]]) {
    assert.ok("error" in validateEastGateCatchUpSelection(ids, false, [EAST_GATE_SLUG]));
  }
  assert.ok("error" in validateEastGateCatchUpSelection([1], true, [EAST_GATE_SLUG]));
  assert.ok("error" in validateEastGateCatchUpSelection([1], false, ["west-gate-nvr"]));
  assert.ok("error" in validateEastGateCatchUpSelection([1], false, [EAST_GATE_SLUG, "west-gate-nvr"]));
});

test("pending is a discrepancy while approval and lease rules still block", () => {
  const now = new Date("2030-01-01T00:00:00.000Z");
  const base = {
    eastStatus: "not_synced" as const,
    selfRegistered: false,
    residentType: null,
    leaseExpiresAt: null,
    latestRegistrationApproved: false,
  };
  assert.equal(eastGateCatchUpBlockedReason(base, now), null);
  assert.equal(eastGateCatchUpBlockedReason({ ...base, eastStatus: "pending" }, now), null);
  assert.match(eastGateCatchUpBlockedReason({
    ...base,
    eastStatus: "pending",
    selfRegistered: true,
  }, now)!, /Self-registered/);
  assert.match(eastGateCatchUpBlockedReason({ ...base, selfRegistered: true }, now)!, /Self-registered/);
  assert.match(eastGateCatchUpBlockedReason({
    ...base,
    residentType: "tenant",
    leaseExpiresAt: new Date("2029-12-31T00:00:00.000Z"),
    latestRegistrationApproved: true,
  }, now)!, /expired/);
  assert.match(eastGateCatchUpBlockedReason({
    ...base,
    residentType: "tenant",
    leaseExpiresAt: new Date("2031-01-01T00:00:00.000Z"),
  }, now)!, /not approved/);
  assert.equal(eastGateCatchUpBlockedReason({
    ...base,
    residentType: "tenant",
    leaseExpiresAt: new Date("2031-01-01T00:00:00.000Z"),
    latestRegistrationApproved: true,
  }, now), null);
});

test("a worker recheck skip is failed and pauses instead of becoming green", () => {
  const job = { completed: 0, succeeded: 0, failed: 0, stopRequested: false };
  recordCatchUpRecheckSkip(job, "Resident no longer differs");
  assert.deepEqual(job, {
    completed: 1,
    succeeded: 0,
    failed: 1,
    stopRequested: true,
    lastError: "Resident no longer differs",
  });
});

test("exclusive start reservation stays held until explicitly released", () => {
  const guard = new ExclusiveStartGuard();
  const release = guard.tryAcquire();
  assert.equal(typeof release, "function");
  assert.equal(guard.tryAcquire(), null);
  release!();
  const replacementRelease = guard.tryAcquire();
  assert.equal(typeof replacementRelease, "function");
  replacementRelease!();
});