import assert from "node:assert/strict";
import test from "node:test";
import { csvCell, residentExportFilename, storedSiteAction } from "./resident-export";

test("csvCell quotes fields and neutralizes spreadsheet formulas", () => {
  assert.equal(csvCell('Jane, "JJ"'), '"Jane, ""JJ"""');
  assert.equal(csvCell(" =2+2"), "\"' =2+2\"");
  assert.equal(csvCell("-10+cmd"), "\"'-10+cmd\"");
  assert.equal(csvCell(null), '""');
});

test("export filenames identify site scope and do not permit path or formula characters", () => {
  assert.match(residentExportFilename("east-gate-nvr"), /^residents-east-gate-nvr-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.match(residentExportFilename(), /^residents-all-sites-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.match(residentExportFilename("../=west"), /^residents-[-a-zA-Z0-9_]+-\d{4}-\d{2}-\d{2}\.csv$/);
});

test("storedSiteAction discloses stored-only status", () => {
  assert.equal(storedSiteAction(undefined), "Not linked");
  assert.equal(storedSiteAction({ unifiUserId: " ", syncStatus: "error" }), "Not linked");
  assert.equal(
    storedSiteAction({ unifiUserId: "user-1", syncStatus: "synced" }),
    "Last sync successful; not live verified",
  );
  assert.equal(
    storedSiteAction({ unifiUserId: "user-1", syncStatus: "pending" }),
    "Needs attention",
  );
});