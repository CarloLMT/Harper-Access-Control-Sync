import test from "node:test";
import assert from "node:assert/strict";
import { loadResidentList } from "./resident-list-request";

test("successful residents load bypasses HTTP cache and preserves filters", async () => {
  await loadResidentList({ archived: "true" }, undefined, async (params, options) => {
    assert.equal(params?.archived, "true");
    assert.equal(options?.cache, "no-store");
    assert.ok(options?.signal);
    return [];
  });
});

test("stalled request aborts with a retry message, never an empty result", async () => {
  await assert.rejects(loadResidentList({}, undefined, async (_params, options) =>
    new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(options.signal?.reason));
    }), 5), /took too long.*retry/);
});

test("navigation cancellation is forwarded and server errors stay errors", async () => {
  const controller = new AbortController();
  controller.abort(new Error("Navigation cancelled"));
  await assert.rejects(loadResidentList({}, controller.signal, async (_params, options) => {
    options?.signal?.throwIfAborted();
    return [];
  }), /Navigation cancelled/);
  await assert.rejects(loadResidentList({}, undefined, async () => {
    throw new Error("Authentication required");
  }), /Authentication required/);
});