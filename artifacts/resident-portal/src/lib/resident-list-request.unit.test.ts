import test from "node:test";
import assert from "node:assert/strict";
import { isImportedFromUniFi, loadResidentList, residentListScope, siteStatusLabel } from "./resident-list-request";

test("UniFi badge requires explicit profile origin, never site links or sync status", () => {
  assert.equal(isImportedFromUniFi("unifi_import"), true);
  for (const source of ["resisync", undefined, null, "synced"]) {
    assert.equal(isImportedFromUniFi(source), false);
  }
});

test("unmapped gate status describes stored mapping, not absence of access", () => {
  assert.equal(siteStatusLabel("not_synced", null), "No connection recorded");
  assert.equal(siteStatusLabel("not_synced", "user-1"), "not synced");
  assert.equal(siteStatusLabel("error", null), "error");
});

test("default active scope searches all profile sources; workqueues and archive opt in explicitly", async () => {
  const search = "  Example.COM  ";
  await loadResidentList({ ...residentListScope("all", false), search }, undefined, async (params) => {
    assert.equal(params?.search, search);
    assert.equal(params?.archived, undefined);
    assert.equal(params?.residentGroup, undefined);
    assert.equal(params?.selfRegistered, undefined);
    return [];
  });
  for (const view of ["sync_eligible", "unverified_tenants", "new_registrations"] as const) {
    assert.equal(residentListScope(view, false).residentGroup, view);
    assert.deepEqual(residentListScope(view, true), { archived: "true", residentGroup: undefined });
  }
});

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