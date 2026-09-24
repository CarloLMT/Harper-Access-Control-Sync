import assert from "node:assert/strict";
import test from "node:test";
import {
  fillMissingResidentFields,
  resolveUnifiImport,
  UnifiImportResolutionIndex,
} from "./unifi-import-resolution";

const resident = {
  id: 10, firstName: "José", lastName: "Smith", email: "JOSE@example.com",
  unitNumber: "12-A", address: "Oak Drive", archivedAt: null,
};
const incoming = {
  siteId: 2, unifiUserId: "controller-2", firstName: "Jose", lastName: "Smith",
  email: "jose@example.com", unitNumber: "12A", address: "",
};

test("same person at a second site links to one resident", () => {
  const result = resolveUnifiImport(incoming, [resident], [
    { residentId: 10, siteId: 1, unifiUserId: "controller-1" },
  ]);
  assert.equal(result.status, "match");
  assert.equal(result.residentId, 10);
});

test("an exact site/user link is authoritative and repeat imports update it", () => {
  const result = resolveUnifiImport(incoming, [resident], [
    { residentId: 10, siteId: 2, unifiUserId: "controller-2" },
  ]);
  assert.equal(result.status, "linked");
  assert.equal(result.residentId, 10);
});

test("email requires a compatible full name", () => {
  const result = resolveUnifiImport({ ...incoming, firstName: "Someone" }, [resident], []);
  assert.equal(result.status, "review");
  assert.match(result.reason, /conflict/i);
});

test("name-only and conflicting name/email evidence never creates a profile", () => {
  assert.equal(resolveUnifiImport({ ...incoming, email: "", unitNumber: "", address: "" }, [resident], []).status, "review");
  assert.equal(resolveUnifiImport({ ...incoming, email: "other@example.com" }, [resident], []).status, "review");
});

test("duplicate email, archived matches, and missing identity require review", () => {
  const duplicate = { ...resident, id: 11 };
  assert.equal(resolveUnifiImport(incoming, [resident, duplicate], []).status, "review");
  assert.equal(resolveUnifiImport(incoming, [{ ...resident, archivedAt: new Date() }], []).status, "review");
  assert.equal(resolveUnifiImport({ ...incoming, firstName: "", lastName: "", email: "" }, [], []).status, "review");
});

test("genuinely new full names may create a profile", () => {
  assert.equal(resolveUnifiImport({ ...incoming, firstName: "New", lastName: "Person", email: "" }, [resident], []).status, "new");
});

test("a single-field controller name is valid while an empty name needs review", () => {
  assert.equal(resolveUnifiImport({ ...incoming, firstName: "Mononym", lastName: "", email: "" }, [], []).status, "new");
  assert.equal(resolveUnifiImport({ ...incoming, firstName: "", lastName: "", email: "" }, [], []).status, "review");
});

test("new profile in a batch is reused at a second site, not created twice", () => {
  const index = new UnifiImportResolutionIndex([], []);
  assert.equal(index.resolve(incoming).status, "new");
  index.addResident(resident);
  index.addAccount({ residentId: resident.id, siteId: incoming.siteId, unifiUserId: incoming.unifiUserId });
  const next = index.resolve({ ...incoming, siteId: 3, unifiUserId: "other-site-user" });
  assert.equal(next.status, "match");
  assert.equal(next.residentId, resident.id);
});

test("rechecking a changed resident does not reuse stale name or email evidence", () => {
  const current = { ...resident };
  const index = new UnifiImportResolutionIndex([current], []);
  assert.equal(index.resolve(incoming).status, "match");
  Object.assign(current, { firstName: "Other", email: "other@example.com" });
  assert.notEqual(index.resolve(incoming).status, "match");
});

test("manual choice may confirm name-only but is constrained by candidates and ownership", () => {
  const base = { ...incoming, email: "", unitNumber: "", existingResidentId: 10 };
  assert.equal(resolveUnifiImport(base, [resident], []).status, "match");
  assert.equal(resolveUnifiImport({ ...base, existingResidentId: 99 }, [resident], []).status, "review");
  assert.equal(resolveUnifiImport(base, [resident], [
    { residentId: 10, siteId: 2, unifiUserId: "someone-else" },
  ]).status, "review");
});

test("multiple owners and archived exact links require review", () => {
  const accounts = [
    { residentId: 10, siteId: 2, unifiUserId: "controller-2" },
    { residentId: 11, siteId: 2, unifiUserId: "controller-2" },
  ];
  assert.equal(resolveUnifiImport(incoming, [resident, { ...resident, id: 11 }], accounts).status, "review");
  assert.equal(resolveUnifiImport(incoming, [{ ...resident, archivedAt: new Date() }], accounts.slice(0, 1)).status, "review");
});

test("fill-only patches blanks and reports portal-field conflicts", () => {
  const result = fillMissingResidentFields(
    { ...resident, firstName: "", address: "" },
    { firstName: "Jose", lastName: "Different", email: "new@example.com", address: "Oak Drive" },
  );
  assert.deepEqual(result.patch, { firstName: "Jose", address: "Oak Drive" });
  assert.deepEqual(result.conflicts, ["lastName", "email"]);
});

test("fill-only email comparison preserves meaningful punctuation", () => {
  const result = fillMissingResidentFields(
    { ...resident, email: "a.b@example.com" },
    { firstName: "José", lastName: "Smith", email: "ab@example.com" },
  );
  assert.deepEqual(result.conflicts, ["email"]);
});

test("indexed batch resolution sees an earlier link without another database read", () => {
  const index = new UnifiImportResolutionIndex([resident], []);
  assert.equal(index.resolve(incoming).status, "match");
  index.addAccount({ residentId: resident.id, siteId: incoming.siteId, unifiUserId: incoming.unifiUserId });
  assert.equal(index.resolve(incoming).status, "linked");
});

test("controller IDs are site-scoped; an identical ID at another site does not prove identity", () => {
  const index = new UnifiImportResolutionIndex([resident], [
    { residentId: resident.id, siteId: 1, unifiUserId: "shared-id" },
  ]);
  const result = index.resolve({ siteId: 2, unifiUserId: "shared-id", firstName: "Different", lastName: "Person", email: "" });
  assert.equal(result.status, "new");
});

test("unique exact NFC token with compatible name links name-only cross-site accounts", () => {
  const index = new UnifiImportResolutionIndex([resident], [],
    [{ residentId: resident.id, type: "nfc", nfcToken: "A0B1C2D3" }]);
  assert.equal(index.resolve({ ...incoming, email: "", nfcTokens: ["a0b1c2d3"] }).residentId, resident.id);
  assert.equal(index.resolve({ ...incoming, email: "", nfcTokens: ["a0b1c2d3"] }).status, "match");
});

test("duplicate card owners, archived owners, and conflicting strong identifiers require review", () => {
  const second = { ...resident, id: 11, email: "second@example.com" };
  const cards = [
    { residentId: 10, type: "nfc", nfcToken: "A0B1C2D3" },
    { residentId: 11, type: "nfc", nfcToken: "A0B1C2D3" },
  ];
  assert.equal(new UnifiImportResolutionIndex([resident, second], [], cards)
    .resolve({ ...incoming, email: "", nfcTokens: ["A0B1C2D3"] }).status, "review");
  assert.equal(new UnifiImportResolutionIndex([{ ...resident, archivedAt: new Date() }], [], cards.slice(0, 1))
    .resolve({ ...incoming, email: "", nfcTokens: ["A0B1C2D3"] }).status, "review");
  assert.equal(new UnifiImportResolutionIndex([resident, second], [], cards.slice(0, 1))
    .resolve({ ...incoming, email: second.email, nfcTokens: ["A0B1C2D3"] }).status, "review");
});

test("PIN/hash and mobile tokens are never NFC identity evidence", () => {
  const index = new UnifiImportResolutionIndex([resident], [], [
    { residentId: 10, type: "pin", nfcToken: "A0B1C2D3" },
    { residentId: 10, type: "mobile_app", nfcToken: "A0B1C2D3" },
    { residentId: 10, type: "nfc", nfcToken: "$2b$12$hash" },
  ]);
  assert.equal(index.resolve({ ...incoming, email: "", unitNumber: "", address: "", nfcTokens: ["A0B1C2D3", "$2b$12$hash"] }).status, "review");
});

test("matched card owner with another account on this site must be reviewed", () => {
  const index = new UnifiImportResolutionIndex([resident],
    [{ residentId: 10, siteId: 2, unifiUserId: "different" }],
    [{ residentId: 10, type: "nfc", nfcToken: "A0B1C2D3" }]);
  assert.equal(index.resolve({ ...incoming, email: "", nfcTokens: ["A0B1C2D3"] }).status, "review");
});

test("reindexing a filled profile does not invent duplicate email owners", () => {
  const profile = { ...resident, email: "" };
  const index = new UnifiImportResolutionIndex([profile], []);
  profile.email = "jose@example.com";
  index.addResident(profile);
  assert.equal(index.resolve(incoming).status, "match");
  index.addResident(profile);
  assert.equal(index.resolve(incoming).status, "match");
});

test("staff selection cannot override a different email or NFC owner", () => {
  const other = { ...resident, id: 11, email: "other@example.com" };
  assert.equal(resolveUnifiImport({ ...incoming, existingResidentId: 11 }, [resident, other], []).status, "review");
  const index = new UnifiImportResolutionIndex([resident, other], [],
    [{ residentId: 10, type: "nfc", nfcToken: "A0B1C2D3" }]);
  assert.equal(index.resolve({ ...incoming, email: "", nfcTokens: ["A0B1C2D3"], existingResidentId: 11 }).status, "review");
});