import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { LIST_SYNC_ERROR_LIMIT, listSiteAccounts } from "./resident-list-summary";

test("large resident lists return active-site summaries with bounded errors", () => {
  const storedError = "SQL error: " + "x".repeat(25_000);
  const residents = Array.from({ length: 3_700 }, (_, i) => ({ id: i + 1, syncError: storedError }));
  const sites = [
    { id: 1, slug: "north", name: "North" },
    { id: 2, slug: "south", name: "South" },
  ];
  const accounts = residents.map(({ id }) => ({
    residentId: id, siteId: 1, unifiUserId: `user-${id}`,
    syncStatus: "error", syncError: storedError, syncedAt: null,
  }));
  // The list route only selects active sites (or the requested linkedSite).
  const result = listSiteAccounts(residents, sites, accounts);
  assert.equal(result.length, 3_700);
  assert.equal(result[3_699].siteAccounts[0].unifiUserId, "user-3700");
  assert.equal(result[0].siteAccounts[1].syncStatus, "not_synced");
  assert.equal(result[0].siteAccounts[1].syncError, null);
  assert.equal(result[0].syncError?.length, LIST_SYNC_ERROR_LIMIT + 1);
  assert.equal(result[0].siteAccounts[0].syncError?.length, LIST_SYNC_ERROR_LIMIT + 1);
  const body = JSON.stringify(result);
  assert.ok(Buffer.byteLength(body) < 5_000_000);
  assert.ok(gzipSync(body).length < 120_000, "repeated site summaries should compress for transport");
  assert.equal(residents[0].syncError, storedError, "list summary must not alter full stored detail");
  assert.deepEqual(listSiteAccounts(residents.slice(0, 1), sites.slice(1), accounts)[0].siteAccounts.map(a => a.siteSlug), ["south"]);
});