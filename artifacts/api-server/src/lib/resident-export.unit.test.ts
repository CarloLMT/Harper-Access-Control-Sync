import assert from "node:assert/strict";
import test from "node:test";
import { csvCell, storedSiteAction } from "./resident-export";

test("csvCell quotes fields and neutralizes spreadsheet formulas", () => {
  assert.equal(csvCell('Jane, "JJ"'), '"Jane, ""JJ"""');
  assert.equal(csvCell(" =2+2"), "\"' =2+2\"");
  assert.equal(csvCell("-10+cmd"), "\"'-10+cmd\"");
  assert.equal(csvCell(null), '""');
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