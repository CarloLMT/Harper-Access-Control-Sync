import assert from "node:assert/strict";
import test from "node:test";
import { residentExportBody, residentsForSiteView } from "./resident-export-selection";

const residents = [
  { id: 1, firstName: "Alex", siteAccounts: [{ siteSlug: "east", syncStatus: "synced", unifiUserId: "east-1" }, { siteSlug: "west", syncStatus: "error", unifiUserId: "west-1" }] },
  { id: 2, firstName: "Alexandra", siteAccounts: [{ siteSlug: "east", syncStatus: "error", unifiUserId: "east-2" }] },
  { id: 3, firstName: "Alexa", siteAccounts: [{ siteSlug: "west", syncStatus: "synced", unifiUserId: "west-3" }] },
  { id: 4, firstName: "Jamie", siteAccounts: [] },
  { id: 5, firstName: "Jamie", siteAccounts: [{ siteSlug: "east", syncStatus: "pending", unifiUserId: null }] },
];

test("site export uses all filtered matching rows, including rows beyond the visible page", () => {
  // Simulate the list endpoint's name search; the export consumes that full result, not the visible page.
  const searchMatches = residents.filter((resident) => resident.firstName.toLowerCase().includes("alex"));
  const eastView = residentsForSiteView(searchMatches, "east", "all")!;
  const visiblePage = eastView.slice(0, 1);
  assert.deepEqual(visiblePage.map((r) => r.id), [1]);
  assert.deepEqual(residentExportBody(eastView, "east"), { residentIds: [1, 2], siteSlug: "east" });
  assert.deepEqual(residentExportBody(residentsForSiteView(searchMatches, "east", "error")!, "east"),
    { residentIds: [2], siteSlug: "east" });
  assert.deepEqual(residentExportBody(residentsForSiteView(searchMatches, "west", "error")!, "west"),
    { residentIds: [1], siteSlug: "west" });
});

test("all-sites export includes every matching resident once regardless of site or pagination", () => {
  assert.deepEqual(residentExportBody(residentsForSiteView(residents, null, "all")!, null),
    { residentIds: [1, 2, 3, 4, 5] });
  assert.deepEqual(residentExportBody(residentsForSiteView(residents.slice(1, 3), null, "all")!, null),
    { residentIds: [2, 3] });
});