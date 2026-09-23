import assert from "node:assert/strict";
import test from "node:test";
import { formatImportElapsed, getImportProgressDisplay } from "./import-progress";

test("running enrichment never appears finished and identifies committed profiles", () => {
  const display = getImportProgressDisplay({
    status: "running",
    phase: "enrichment",
    phaseProcessed: 8,
    phaseTotal: 8,
    profilesCommitted: true,
  });

  assert.equal(display.percent, 99);
  assert.match(display.detail, /profiles are saved/i);
  assert.match(display.detail, /credentials/i);
});

test("profile stage distinguishes pending commit from saved work", () => {
  const display = getImportProgressDisplay({
    status: "running",
    phase: "profiles",
    phaseProcessed: 3,
    phaseTotal: 10,
    profilesCommitted: false,
  });

  assert.equal(display.percent, 30);
  assert.match(display.detail, /pending commit/i);
  assert.equal(display.count, "3 of 10");
});

test("elapsed time is derived only from timestamps", () => {
  assert.equal(formatImportElapsed("2025-01-01T00:00:00.000Z", Date.parse("2025-01-01T00:01:05.000Z")), "1m 5s");
});