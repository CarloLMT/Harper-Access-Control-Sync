import { test } from "node:test";
import assert from "node:assert/strict";
import { isFutureExpiry, retainVisibleSelection } from "./review-safety";

test("expired, malformed and missing reviews fail closed at click time", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  for (const expiry of [null, undefined, "", "invalid", "2025-12-31", "2026-01-01T00:00:00Z"]) {
    assert.equal(isFutureExpiry(expiry, now), false);
  }
  assert.equal(isFutureExpiry("2026-01-01T00:00:01Z", now), true);
});

test("empty refreshed results clear selections instead of retaining hidden records", () => {
  const selected = new Set([1, 2]);
  assert.deepEqual([...retainVisibleSelection(selected, [])], []);
  assert.deepEqual([...retainVisibleSelection(selected, [2, 3])], [2]);
  assert.equal(retainVisibleSelection(selected, [1, 2, 3]), selected);
});