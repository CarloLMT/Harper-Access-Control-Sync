import assert from "node:assert/strict";
import test from "node:test";
import { failedPlateRowKeys, filterPlateRows, type PlateRow, type PlateRun } from "./plate-push";

const row = (changes: Partial<PlateRow>): PlateRow => ({
  rowKey: "east:1", residentId: 1, siteLabel: "East", batch: "NOW", reason: "CSV reference reason",
  csvName: "Reference Name", csvPlates: ["REFERENCE1"], hasBadPlate: false, currentName: "Current Name",
  currentPlates: ["CURRENT1"], archived: false, siteId: 1, siteSlug: "east", siteName: "East",
  mappedUserId: "existing-user", eligible: true, blockedReasons: [], ...changes,
});
const rows = [
  row({}),
  row({ rowKey: "west:1", siteLabel: "West" }),
  row({ rowKey: "east:2", residentId: 2, batch: "LATER", eligible: false, blockedReasons: ["LATER review required"] }),
  row({ rowKey: "west:3", residentId: 3, siteLabel: "West", currentName: null, eligible: false, blockedReasons: ["Missing resident"] }),
];
test("all batches / both gates retains every reference row including blocked and missing residents", () => {
  assert.deepEqual(filterPlateRows(rows, "all", "all", ""), rows);
  assert.equal(filterPlateRows(rows, "all", "LATER", "").length, 1);
});
test("gate and priority filters do not expand selection to another gate", () => {
  assert.deepEqual(filterPlateRows(rows, "East", "NOW", "").map(r => r.rowKey), ["east:1"]);
  assert.deepEqual(filterPlateRows(rows, "West", "NOW", "").filter(r => r.eligible).map(r => r.rowKey), ["west:1"]);
});
test("search supports ID, current name and plate plus CSV reference name and plate", () => {
  for (const search of ["current name", " current1 ", "reference name", "reference1"]) {
    assert.equal(filterPlateRows(rows, "East", "NOW", search).length, 1);
  }
  assert.deepEqual(filterPlateRows(rows, "all", "all", "3").map(r => r.rowKey), ["west:3"]);
  assert.equal(filterPlateRows(rows, "all", "all", "not found").length, 0);
});
test("retry includes failed row/site keys only and never running, successful, pending or cancelled records", () => {
  const result = (rowKey: string, status: PlateRun["results"][number]["status"]) => ({
    rowKey, status, residentId: 1, siteLabel: rowKey.split(":")[0], added: 0, alreadyPresent: 0, error: null,
  });
  const run: PlateRun = {
    id: "test", status: "completed", startedAt: "", finishedAt: "", total: 5, completed: 5,
    added: 1, alreadyPresent: 1, failed: 1, cancelRequested: false,
    results: [result("East:1", "failed"), result("West:1", "succeeded"), result("East:2", "pending"), result("West:3", "cancelled"), result("East:1", "failed")],
  };
  assert.deepEqual(failedPlateRowKeys(run), ["East:1"]);
  assert.deepEqual(failedPlateRowKeys({ ...run, status: "running" }), []);
});