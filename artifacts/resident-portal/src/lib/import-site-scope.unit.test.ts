import assert from "node:assert/strict";
import test from "node:test";
import { clearImportSiteSelection, forImportSite } from "./import-site-scope";

const accounts = [
  { siteId: 1, user: "one" },
  { siteId: 2, user: "two" },
];

test("no selected site exposes no import, bulk selection or export accounts", () => {
  assert.deepEqual(forImportSite(accounts, undefined), []);
});

test("switching site clears selections, and all bulk and export inputs stay site-scoped", () => {
  const selected = new Map([["1:one", accounts[0]]]);
  const nextSelection = clearImportSiteSelection<typeof accounts[number]>();
  assert.equal(selected.size, 1);
  assert.equal(nextSelection.size, 0);
  assert.deepEqual(forImportSite(accounts, 2), [accounts[1]]);
  assert.deepEqual(forImportSite([...selected.values()], 2), []);
  assert.deepEqual(forImportSite(accounts, 1), [accounts[0]]);
});