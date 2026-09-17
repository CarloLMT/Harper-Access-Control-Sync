import assert from "node:assert/strict";
import test from "node:test";
import { resolveSyncOperationResult } from "./sync-operation-result";

test("required credential failures prevent a successful site result", () => {
  const result = resolveSyncOperationResult(
    ["LPR: assignment rejected", "EZ Tag NFC: invalid EZ tag 123"],
    [],
  );

  assert.equal(result.success, false);
  assert.equal(
    result.syncError,
    "Required sync operations failed: LPR: assignment rejected; EZ Tag NFC: invalid EZ tag 123",
  );
  assert.match(result.message, /Required sync operations failed/);
});

test("optional group warnings do not prevent a successful site result", () => {
  const result = resolveSyncOperationResult([], ["Group: group endpoint unavailable"]);

  assert.equal(result.success, true);
  assert.equal(result.syncError, null);
  assert.equal(
    result.message,
    "Synced (optional warnings: Group: group endpoint unavailable)",
  );
});

test("all completed operations produce a clean successful result", () => {
  assert.deepEqual(resolveSyncOperationResult([], []), {
    success: true,
    message: "Synced",
    syncError: null,
  });
});

test("required failures remain separate from optional warnings", () => {
  const result = resolveSyncOperationResult(
    ["PIN: assignment failed"],
    ["Group: no matching group"],
  );

  assert.equal(result.success, false);
  assert.equal(result.syncError, "Required sync operations failed: PIN: assignment failed");
  assert.match(result.message, /optional warnings: Group: no matching group/);
});