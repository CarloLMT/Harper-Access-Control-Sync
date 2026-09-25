import assert from "node:assert/strict";
import test from "node:test";
import { failedPlateRowKeys, filterPlateRows, paginatePlateRows, allFilteredPlateKeys, type PlateRow, type PlateRun } from "./plate-push";

const row = (changes: Partial<PlateRow>): PlateRow => ({
  rowKey: "east:1", residentId: 1, siteLabel: "East", currentName: "Current Name",
  currentPlates: ["CURRENT1"], archived: false, siteId: 1, siteSlug: "east", siteName: "East",
  mappedUserId: "existing-user", eligible: true, blockedReasons: [], ...changes,
});
const rows = [
  row({}),
  row({ rowKey: "west:1", siteLabel: "West" }),
  row({ rowKey: "east:2", residentId: 2, currentName: "Other Person", currentPlates: [], eligible: false, blockedReasons: ["No current plates"] }),
];
test("all rows default and page-size choices never limit all-matching selection", () => {
  const many = Array.from({ length: 2071 }, (_, i) => row({ residentId: i + 1, rowKey: `east:${i + 1}`, eligible: i % 2 === 0 }));
  assert.equal(paginatePlateRows(many, 0, "all").rows.length, 2071);
  for (const size of [50, 100, 250]) {
    const page = paginatePlateRows(many, 0, size);
    assert.equal(page.first, 1); assert.equal(page.last, size);
    assert.equal(page.rows.length, size);
    const selected = allFilteredPlateKeys(many);
    assert.equal(selected.size, 2071);
    assert.ok(selected.has("east:2071")); assert.ok(selected.has("east:2"));
  }
  const last = paginatePlateRows(many, 99, 50);
  assert.equal(last.first, 2051); assert.equal(last.last, 2071);
  assert.equal(paginatePlateRows([], 0, "all").first, 0);
  assert.equal(allFilteredPlateKeys(filterPlateRows(rows, "East", "2")).size, 1);
});
test("chosen gate shows every current resident once including those needing attention", () => {
  const east = filterPlateRows(rows, "East", "");
  assert.equal(east.length, 2);
  assert.equal(new Set(east.map(r => r.residentId)).size, east.length);
});
test("gate selection does not expand to another gate", () => {
  assert.deepEqual(filterPlateRows(rows, "East", "").filter(r => r.eligible).map(r => r.rowKey), ["east:1"]);
  assert.deepEqual(filterPlateRows(rows, "West", "").filter(r => r.eligible).map(r => r.rowKey), ["west:1"]);
});
test("search uses only current database names, IDs and plates", () => {
  for (const search of ["current name", " current1 "]) {
    assert.equal(filterPlateRows(rows, "East", search).length, 1);
  }
  assert.deepEqual(filterPlateRows(rows, "East", "2").map(r => r.rowKey), ["east:2"]);
  assert.equal(filterPlateRows(rows, "East", "reference name").length, 0);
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