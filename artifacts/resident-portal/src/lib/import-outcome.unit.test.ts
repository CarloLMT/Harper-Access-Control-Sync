import assert from "node:assert/strict";
import test from "node:test";
import { getImportOutcome } from "./import-outcome";

test("failed, partial, successful and unchanged imports have honest headings", () => {
  assert.equal(getImportOutcome({ imported: 0, linked: 0, updated: 0, errors: ["Transaction failed"] }).title, "Import failed");
  assert.equal(getImportOutcome({ imported: 1, linked: 0, updated: 0, errors: ["One invalid record"] }).title, "Import completed with errors");
  assert.equal(getImportOutcome({ imported: 0, linked: 1, updated: 2, errors: [] }).hasErrors, false);
  assert.equal(getImportOutcome({ imported: 0, linked: 0, updated: 0, errors: [] }).failed, false);
});