import { findGateContacts, gateCandidate, selectedGateAccount } from "./gate-link-review";
import assert from "node:assert/strict";
import test from "node:test";
import { allocateSyncIdentity, creationIdentity, hasUnresolvedImportReservation, type AllocationAdapter, type CreationAttempt } from "./sync-allocation";
import { createSiteClient, type UnifiUser } from "./unifi";
import { withSyncSiteLock } from "./sync-site-lock";
import { UnifiAccountConflictError, isUnifiAccountConflict } from "./unifi-account-conflict";

const resident = { id: 1, firstName: "Alice", lastName: "Smith", email: "alice@resident.test", phone: "5551234567", address: null };
const remote = { id: "remote", first_name: "Alice", last_name: "Smith", user_email: resident.email, phone: resident.phone };
test("only the evidenced account conflict code authorizes bounded reconciliation", () => {
  assert.equal(isUnifiAccountConflict("CODE_ADMIN_EMAIL_EXIST"), true);
  for (const code of [undefined, null, "Already exists in UniFi", "CODE_CREDS_LICENSE_PLATE_ALREADY_EXIST", "CODE_SYSTEM_ERROR"]) {
    assert.equal(isUnifiAccountConflict(code), false);
  }
});

test("confirmed duplicate is reconciled by one fresh inventory, exact read and claim before update", async () => {
  const h = harness();
  let creates = 0, scans = 0, updates = 0, reads = 0;
  h.adapter.listUsersStrict = async () => ++scans === 1 ? [] : [remote];
  h.adapter.getUser = async (id) => { reads++; assert.equal(id, remote.id); return remote; };
  h.adapter.sync = async (id) => {
    if (!id) { creates++; throw new UnifiAccountConflictError(); }
    assert.equal(h.adapter.storedId, remote.id, "claim must commit before update");
    updates++;
    return id;
  };
  assert.equal(await allocateSyncIdentity(resident, h.adapter), remote.id);
  assert.deepEqual({ creates, scans, updates, reads }, { creates: 1, scans: 2, updates: 1, reads: 1 });
  assert.equal(h.adapter.attempts[0]?.state, "confirmed");
  await allocateSyncIdentity(resident, h.adapter);
  assert.equal(creates, 1, "subsequent attempts update the recovered ID");
});

test("duplicate recovery fails closed for missing, ambiguous, owned, incomplete or changed identities", async () => {
  for (const mode of ["missing", "ambiguous", "owned", "incomplete", "wrong-id", "changed-contact", "persist"]) {
    const h = harness();
    let scans = 0, creates = 0, updates = 0;
    h.adapter.listUsersStrict = async () => {
      if (++scans === 1) return [];
      if (mode === "incomplete") throw new Error("inventory incomplete");
      if (mode === "missing") return [];
      if (mode === "owned") h.adapter.owners.set(remote.id, [99]);
      return mode === "ambiguous" ? [remote, { ...remote, id: "other" }] : [remote];
    };
    h.adapter.getUser = async () => mode === "wrong-id" ? { ...remote, id: "wrong" }
      : mode === "changed-contact" ? { ...remote, user_email: "different@resident.test" } : remote;
    h.adapter.sync = async (id) => {
      if (id) { updates++; return id; }
      creates++;
      throw new UnifiAccountConflictError();
    };
    if (mode === "persist") h.failPersist(true);
    await assert.rejects(allocateSyncIdentity(resident, h.adapter));
    assert.deepEqual({ creates, updates, scans }, { creates: 1, updates: 0, scans: 2 }, mode);
    assert.equal(h.adapter.attempts[0]?.state, "unknown");
    // An unresolved conflict must never grant permission for another POST.
    await allocateSyncIdentity(resident, h.adapter).catch(() => {});
    assert.equal(creates, 1, mode);
  }
});
test("imports cannot allocate around an unresolved creation journal without a claim", () => {
  const attempt: CreationAttempt = { ...creationIdentity(resident), residentId: resident.id,
    state: "pending", unifiUserId: remote.id };
  const renamed = { ...resident, firstName: "Changed", lastName: "Identity", email: "", phone: "" };
  assert.equal(hasUnresolvedImportReservation(renamed, remote.id, null, [attempt]), true);
  assert.equal(hasUnresolvedImportReservation(resident, remote.id, resident.id, [attempt]), false);
  assert.equal(hasUnresolvedImportReservation(resident, "different-account", resident.id, [attempt]), true);
  assert.equal(hasUnresolvedImportReservation(resident, remote.id, 2, [attempt]), true);
  assert.equal(hasUnresolvedImportReservation(resident, remote.id, null,
    [{ ...attempt, state: "unknown", unifiUserId: null }]), true);
  assert.equal(hasUnresolvedImportReservation(renamed, "unrelated", null, [attempt]), false);
});
function harness() {
  let created = 0;
  let updated = 0;
  let failPersist = false;
  let timeout = false;
  let inventory: UnifiUser[] = [];
  const adapter: AllocationAdapter = {
    storedId: null, owners: new Map(), residents: [resident], attempts: [],
    getUser: async (id) => {
      const user = inventory.find((u) => u.id === id);
      if (!user) throw new Error("CODE_USER_ACCOUNT_NOT_EXIST");
      return user;
    },
    listUsersStrict: async () => inventory,
    saveAttempt: async (a: CreationAttempt) => {
      adapter.attempts = [...adapter.attempts.filter((v) => v.residentId !== a.residentId), { ...a }];
    },
    finalize: async (id, attempt) => {
      if (adapter.owners.get(id)?.some((owner) => owner !== resident.id)) throw new Error("IDENTITY_REVIEW_REQUIRED");
      if (failPersist) throw new Error("database unavailable");
      adapter.owners.set(id, [resident.id]);
      adapter.storedId = id;
      if (attempt) await adapter.saveAttempt(attempt);
    },
    sync: async (id) => {
      if (id) { updated++; return id; }
      assert.equal(adapter.attempts[0]?.state, "pending", "intent must commit before POST");
      created++;
      inventory.push(remote);
      if (timeout) throw new Error("timeout");
      return remote.id;
    },
  };
  return {
    adapter, counts: () => ({ created, updated }),
    setInventory: (users: UnifiUser[]) => { inventory = users; },
    failPersist: (value: boolean) => { failPersist = value; },
    timeout: () => { timeout = true; },
  };
}

test("new identity creates once; subsequent sync updates exact exclusively owned link", async () => {
  const h = harness();
  await allocateSyncIdentity(resident, h.adapter);
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 1, updated: 1 });
});

test("credential discovery links a renamed manual account and repeats exact updates without inventory", async () => {
  const h = harness();
  h.adapter.credentials = { plates: ["TX ABC-123"], pins: ["4826"], nfc: ["aabb"] };
  h.setInventory([{ ...remote, first_name: "Changed", user_email: "", email: resident.email }]);
  h.adapter.getUser = async () => ({
    ...remote, first_name: "Changed", user_email: "", email: resident.email,
    license_plates: ["ABC123"], pin_code: { token: "4826" }, nfc_cards: [{ token: "AABB" }],
  } as UnifiUser);
  await allocateSyncIdentity(resident, h.adapter);
  h.adapter.listUsersStrict = async () => { throw new Error("must not scan a verified mapping"); };
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 0, updated: 2 });
});

test("hashed PINs and omitted plates on unrelated accounts do not block creation", async () => {
  for (const pin of ["********", "a".repeat(64), undefined]) {
    const h = harness();
    h.adapter.credentials = { plates: ["ABC123"], pins: ["4826"], nfc: [] };
    h.setInventory([{ id: "other", first_name: "Other", last_name: "Person",
      pin_code: pin ? { token: pin } : undefined } as UnifiUser]);
    await allocateSyncIdentity(resident, h.adapter);
    assert.deepEqual(h.counts(), { created: 1, updated: 0 });
  }
});

test("hashed PINs never hide a same-person contact match", async () => {
  const h = harness();
  h.adapter.credentials = { plates: [], pins: ["4826"], nfc: [] };
  h.setInventory([{ ...remote, pin_code: { token: "a".repeat(64) } } as UnifiUser]);
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 0, updated: 1 });
});

test("plate A versus PIN B cannot create or choose either account", async () => {
  const h = harness();
  h.adapter.credentials = { plates: ["ABC123"], pins: ["4826"], nfc: [] };
  h.setInventory([
    { ...remote, license_plates: ["ABC123"], pin_code: null },
    { id: "other", first_name: "Bob", last_name: "Jones", license_plates: [], pin_code: { token: "4826" } } as UnifiUser,
  ]);
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /IDENTITY_REVIEW_REQUIRED/);
  assert.deepEqual(h.counts(), { created: 0, updated: 0 });
});

test("credential alone requires corroboration; shared local PIN and archived claims reserve ownership", async () => {
  for (const mode of ["alone", "shared", "claimed"]) {
    const h = harness();
    h.adapter.credentials = { plates: [], pins: ["4826"], nfc: [] };
    h.setInventory([{ ...remote, ...(mode === "alone" ? {
      first_name: "Other", last_name: "Person", phone: "", user_email: "",
    } : {}), pin_code: { token: "4826" } } as UnifiUser]);
    if (mode === "shared") h.adapter.localCredentials = new Map([[2, { plates: [], pins: ["4826"], nfc: [] }]]);
    if (mode === "claimed") h.adapter.owners.set(remote.id, [2]);
    await assert.rejects(allocateSyncIdentity(resident, h.adapter), /IDENTITY_REVIEW_REQUIRED/);
    assert.deepEqual(h.counts(), { created: 0, updated: 0 });
  }
});

test("two independent credentials corroborate without contact; NFC matching ignores case", async () => {
  const h = harness();
  h.adapter.credentials = { plates: [], pins: ["4826"], nfc: ["aabb"] };
  h.setInventory([{ id: "remote", first_name: "Changed", last_name: "Name",
    pin_code: { token: "4826" }, nfc_cards: [{ token: "AABB" }] } as UnifiUser]);
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 0, updated: 1 });
});

test("secondary contact corroborates plate ownership and secondary household overlap blocks", async () => {
  const person = { ...resident, email: null, phone: null, secEmail: resident.email };
  const h = harness();
  h.adapter.residents = [person];
  h.adapter.credentials = { plates: ["ABC123"], pins: [], nfc: [] };
  h.setInventory([{ ...remote, first_name: "Changed", license_plates: [
    { credential: "ABC123", credential_type: "license", credential_status: "active" },
  ] }]);
  await allocateSyncIdentity(person, h.adapter);
  assert.deepEqual(h.counts(), { created: 0, updated: 1 });
  const shared = harness();
  shared.adapter.residents.push({ ...resident, id: 2, firstName: "Other", email: null,
    phone: null, secEmail: resident.email });
  shared.setInventory([remote]);
  await assert.rejects(allocateSyncIdentity(resident, shared.adapter), /shares this name or contact/);
  assert.equal(shared.counts().created, 0);
});

test("late inventory credential candidates cannot be missed after a page-sized prefix", async () => {
  const h = harness();
  h.adapter.credentials = { plates: ["ABC123"], pins: [], nfc: [] };
  h.setInventory([
    ...Array.from({ length: 205 }, (_, i) => ({
      id: `other-${i}`, first_name: `Other${i}`, last_name: "Person", license_plates: [],
    })),
    { ...remote, license_plates: ["ABC123"] },
  ]);
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 0, updated: 1 });
});

test("complete credential inventory with no candidate preserves journaled creation", async () => {
  const h = harness();
  h.adapter.credentials = { plates: ["ABC123"], pins: ["4826"], nfc: ["aabb"] };
  h.setInventory([{ id: "other", first_name: "Other", last_name: "Person",
    license_plates: [], pin_code: null, nfc_cards: [] }]);
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 1, updated: 0 });
  assert.equal(h.adapter.attempts[0]?.state, "confirmed");
});
test("incomplete inventory and malformed exact read cannot create", async () => {
  const h = harness();
  h.adapter.listUsersStrict = async () => { throw new Error("page 2 failed"); };
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /page 2 failed/);
  assert.equal(h.counts().created, 0);
  h.adapter.storedId = remote.id;
  h.adapter.getUser = async () => ({ ...remote, id: "wrong" });
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /malformed/);
  assert.equal(h.counts().created, 0);
});
test("timeout then retry reconciles unique inventory, never sends a second POST", async () => {
  const h = harness();
  h.timeout();
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /creation outcome is uncertain/);
  assert.equal(h.adapter.attempts[0]?.state, "unknown");
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 1, updated: 1 });
});
test("unknown creation with no visible result stays blocked", async () => {
  const h = harness();
  h.timeout();
  await assert.rejects(allocateSyncIdentity(resident, h.adapter));
  h.setInventory([]);
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /earlier creation outcome is unknown/);
  assert.equal(h.counts().created, 1);
});
test("remote success plus atomic finalization failure recovers pending journal ID", async () => {
  const h = harness();
  h.failPersist(true);
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /database unavailable/);
  assert.equal(h.adapter.attempts[0]?.state, "pending");
  assert.equal(h.adapter.attempts[0]?.unifiUserId, remote.id);
  assert.equal(h.adapter.owners.size, 0, "failed finalization cannot commit an isolated claim");
  assert.equal(h.adapter.storedId, null);
  h.failPersist(false);
  await allocateSyncIdentity(resident, h.adapter);
  assert.equal(h.counts().created, 1);
  assert.equal(h.adapter.storedId, remote.id);
  assert.equal(h.adapter.attempts[0]?.state, "confirmed");
});
test("failed acknowledgement of returned-ID journal write never erases recovery ID", async () => {
  const h = harness();
  const save = h.adapter.saveAttempt;
  let fail = true;
  h.adapter.saveAttempt = async (attempt) => {
    await save(attempt);
    if (attempt.unifiUserId && fail) {
      fail = false;
      throw new Error("commit acknowledgement lost");
    }
  };
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /creation outcome is uncertain/);
  assert.equal(h.adapter.attempts[0]?.unifiUserId, remote.id);
  h.adapter.listUsersStrict = async () => { throw new Error("recovery must use exact ID"); };
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 1, updated: 1 });
});

test("credential and name cannot override contradictory remote contacts", async () => {
  for (const conflict of [{ user_email: "other@resident.test" }, { phone: "5559999999" }]) {
    const h = harness();
    h.adapter.credentials = { plates: ["ABC123"], pins: [], nfc: [] };
    h.setInventory([{ ...remote, ...conflict, license_plates: ["ABC123"] }]);
    await assert.rejects(allocateSyncIdentity(resident, h.adapter), /IDENTITY_REVIEW_REQUIRED/);
    assert.deepEqual(h.counts(), { created: 0, updated: 0 });
  }
});

test("empty normalized plate credentials are not identity evidence", async () => {
  const h = harness();
  h.adapter.credentials = { plates: ["---"], pins: [], nfc: [] };
  h.setInventory([{ id: "other", first_name: "Other", last_name: "Person", license_plates: ["---"] } as UnifiUser]);
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 1, updated: 0 });
});
test("older confirmed creation journal with missing mapping still recovers", async () => {
  const h = harness();
  h.failPersist(true);
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /database unavailable/);
  h.adapter.attempts[0]!.state = "confirmed"; // previously deployed journal ordering
  h.failPersist(false);
  await allocateSyncIdentity(resident, h.adapter);
  assert.equal(h.counts().created, 1);
  assert.equal(h.adapter.storedId, remote.id);
});
test("reviewed merge survivor updates while preserving source creation provenance", async () => {
  const h = harness();
  await allocateSyncIdentity(resident, h.adapter);
  const sourceAttempt = { ...h.adapter.attempts[0]!, residentId: 2 };
  h.adapter.attempts = [sourceAttempt];
  h.adapter.residents.push({ ...resident, id: 2, archivedAt: new Date(), mergedInto: resident.id });
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.adapter.attempts, [sourceAttempt], "never rewrite a secondary journal's provenance");
  assert.deepEqual(h.counts(), { created: 1, updated: 1 });
});
test("ordinary archive keeps reservation tombstones; it does not authorize reassignment", async () => {
  const h = harness();
  await allocateSyncIdentity(resident, h.adapter);
  h.adapter.attempts[0]!.residentId = 2;
  h.adapter.residents.push({ ...resident, id: 2, archivedAt: new Date(), mergedInto: null });
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /Another profile has a creation record/);
  assert.deepEqual(h.counts(), { created: 1, updated: 0 });
});
test("reviewed merge ancestry may retain multiple original journals for one site", async () => {
  const h = harness();
  await allocateSyncIdentity(resident, h.adapter);
  const original = h.adapter.attempts[0]!;
  h.adapter.attempts = [{ ...original, residentId: 2 }, { ...original, residentId: 3, fingerprint: "older-source" }];
  h.adapter.residents.push(
    { ...resident, id: 2, archivedAt: new Date(), mergedInto: resident.id },
    { ...resident, id: 3, archivedAt: new Date(), mergedInto: 2 },
  );
  await allocateSyncIdentity(resident, h.adapter);
  assert.equal(h.adapter.attempts.length, 2);
  assert.deepEqual(h.counts(), { created: 1, updated: 1 });
});
test("disappeared link never creates; exclusive owner and local shared household block", async () => {
  const h = harness();
  h.adapter.storedId = "deleted";
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /Previously linked/);
  h.adapter.storedId = remote.id;
  h.adapter.owners.set(remote.id, [2]);
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /another profile/);
  h.adapter.storedId = null;
  h.adapter.residents.push({ ...resident, id: 2, firstName: "Bob" });
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /Another local profile/);
  assert.equal(h.counts().created, 0);
});
test("paused identity scan creates without a gate read and lets the gate check PINs while preserving conflict recovery", async () => {
  const h = harness();
  let scans = 0;
  h.adapter.skipIdentityScan = true;
  h.adapter.listUsersStrict = async () => { scans++; return [remote]; };
  h.adapter.residents.push({ ...resident, id: 2, firstName: "Alice" });
  await allocateSyncIdentity(resident, h.adapter);
  assert.equal(scans, 0, "no full gate read before creating");
  assert.equal(h.counts().created, 1);

  const pin = harness();
  pin.adapter.skipIdentityScan = true;
  pin.adapter.credentials = { plates: [], pins: ["123456"], nfc: [] };
  pin.adapter.localCredentials = new Map([[2, { plates: [], pins: ["123456"], nfc: [] }]]);
  await allocateSyncIdentity(resident, pin.adapter);
  assert.equal(pin.counts().created, 1);

  const conflict = harness();
  let fresh = 0;
  conflict.adapter.skipIdentityScan = true;
  conflict.adapter.listUsersStrict = async (options) => { if (options?.fresh) fresh++; return [remote]; };
  conflict.adapter.getUser = async () => remote;
  conflict.adapter.sync = async (id) => { if (!id) throw new UnifiAccountConflictError(); return id; };
  assert.equal(await allocateSyncIdentity(resident, conflict.adapter), remote.id);
  assert.equal(fresh, 1, "a gate-reported duplicate still gets one full read");
});
test("no strong identifiers needs review, not an automatic new account", async () => {
  const h = harness();
  await assert.rejects(allocateSyncIdentity({ ...resident, email: "", phone: "" }, h.adapter), /NEW_ACCOUNT_REVIEW_REQUIRED/);
  assert.equal(h.counts().created, 0);
});
test("ghost update in actual site client never calls createUser", async () => {
  const client = createSiteClient("synthetic", "synthetic");
  let creates = 0;
  client.updateUser = async () => { throw new Error("CODE_USER_ACCOUNT_NOT_EXIST"); };
  client.createUser = async () => { creates++; return remote; };
  await assert.rejects(client.syncResident({ ...resident, email: resident.email, phone: resident.phone, role: "resident", unifiUserId: remote.id }), /IDENTITY_REVIEW_REQUIRED/);
  assert.equal(creates, 0);
});

test("creation transport never retries an ambiguous timeout", async () => {
  let requests = 0;
  const client = createSiteClient("synthetic", "synthetic", undefined, async () => {
    requests++;
    throw new Error("timed out after synthetic request");
  });
  await assert.rejects(client.createUser({ first_name: "Alice", last_name: "Smith" }), /timed out/);
  assert.equal(requests, 1);
});

// Synthetic PostgreSQL session adapter: exercises the production lock wrapper,
// not real controller calls or development/production database writes.
function lockSessions() {
  let tail = Promise.resolve();
  const sessions: { lose(): void; released: boolean }[] = [];
  const factory = () => {
    let release: () => void = () => {};
    const handlers = new Map<string, () => void>();
    const state = { released: false, lose: () => { handlers.get("error")?.(); release(); } };
    sessions.push(state);
    return {
      on: (event: string, handler: () => void) => { handlers.set(event, handler); },
      connect: async () => {},
      query: async (sql: string) => {
        if (sql.includes("pg_advisory_lock(")) {
          assert.ok(sql.includes("1937337955"), "separate site-allocation namespace");
          const previous = tail;
          tail = new Promise<void>((resolve) => { release = resolve; });
          await previous;
        }
        if (sql.includes("pg_advisory_unlock(")) { state.released = true; release(); }
        return { rows: [] };
      },
      end: async () => { state.released = true; release(); },
    } as never;
  };
  return { factory, sessions };
}

test("concurrent same-profile sync serializes through linking and creates once", async () => {
  const h = harness();
  const locks = lockSessions();
  const run = () => withSyncSiteLock(1, async (assertHeld) => {
    await assertHeld();
    return allocateSyncIdentity(resident, h.adapter);
  }, locks.factory);
  await Promise.all([run(), run()]);
  assert.deepEqual(h.counts(), { created: 1, updated: 1 });
  assert.ok(locks.sessions.every((s) => s.released));
});

test("concurrent distinct profiles cannot allocate the same identity", async () => {
  const h = harness();
  const locks = lockSessions();
  const results = await Promise.allSettled([resident, { ...resident, id: 2 }].map((person) =>
    withSyncSiteLock(1, async () => {
      // Re-read mappings under the site lock, as the engine does.
      const adapter = person.id === resident.id ? h.adapter : {
        ...h.adapter, storedId: null, attempts: h.adapter.attempts,
      };
      return allocateSyncIdentity(person, adapter);
    }, locks.factory)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(h.counts().created, 1);
});

test("lost session fences further work and finally releases even on error", async () => {
  const locks = lockSessions();
  await assert.rejects(withSyncSiteLock(1, async (assertHeld) => {
    await assertHeld();
    locks.sessions[0]!.lose();
    await assertHeld();
  }, locks.factory), /lock connection was lost/);
  assert.ok(locks.sessions[0]!.released);
});

test("failed lock health check permanently fences the operation even without an error event", async () => {
  let reads = 0;
  const factory = () => ({
    on: () => {},
    connect: async () => {},
    query: async (sql: string) => {
      if (sql === "SELECT 1" && reads++ === 0) throw new Error("query timeout");
      return { rows: [] };
    },
    end: async () => {},
  }) as never;
  await withSyncSiteLock(1, async (assertHeld) => {
    await assert.rejects(assertHeld(), /query timeout/);
    await assert.rejects(assertHeld(), /lock connection was lost/);
  }, factory);
  assert.equal(reads, 1);
});
test("household partner contacts on a registration never block either partner", async () => {
  const primary = { ...resident, secFirstName: "Bob", secLastName: "Smith", secEmail: "bob@resident.test", secPhone: "5559876543" };
  const partner = { ...resident, id: 2, firstName: "Bob", email: "bob@resident.test", phone: "5559876543" };
  for (const [self, other] of [[primary, partner], [partner, primary]] as const) {
    const h = harness();
    h.adapter.residents = [primary, partner];
    h.setInventory([]);
    await allocateSyncIdentity(self, h.adapter);
    assert.equal(h.counts().created, 1);
    assert.equal(h.adapter.attempts[0]?.residentId, self.id);
    void other;
  }
  // The partner's contacts are not the primary's creation identity.
  assert.notDeepEqual(creationIdentity(primary).identityKeys, creationIdentity(primary, { includeHouseholdPartner: true }).identityKeys);
});

test("a secondary contact with the same name is still the person's own identity", async () => {
  const self = { ...resident, email: null, phone: null, secFirstName: "Alice", secEmail: resident.email };
  const h = harness();
  h.adapter.residents.push({ ...resident, id: 2, firstName: "Other", email: resident.email });
  await assert.rejects(allocateSyncIdentity(self, h.adapter), /shares this name or contact/);
});

test("own name, email or phone overlap still blocks a household registrant", async () => {
  const primary = { ...resident, secFirstName: "Bob", secEmail: "bob@resident.test" };
  const h = harness();
  h.adapter.residents.push({ ...resident, id: 3, firstName: "Carol", email: resident.email });
  await assert.rejects(allocateSyncIdentity(primary, h.adapter), /shares this name or contact/);
  assert.equal(h.counts().created, 0);
});

test("local duplicate review fails before any console inventory scan", async () => {
  const h = harness();
  let scans = 0;
  h.adapter.listUsersStrict = async () => { scans++; return []; };
  h.adapter.residents.push({ ...resident, id: 2, firstName: "Bob" });
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /Another local profile/);
  assert.equal(scans, 0);
});

test("older creation records that included a household partner's contacts stay valid", async () => {
  const primary = { ...resident, secFirstName: "Bob", secEmail: "bob@resident.test" };
  const partner = { ...resident, id: 2, firstName: "Bob", email: "bob@resident.test", phone: null };
  const legacy = creationIdentity(primary, { includeHouseholdPartner: true });
  // The primary's own older record still matches its owner.
  const own = harness();
  own.adapter.residents = [primary, partner];
  own.adapter.attempts.push({ ...legacy, residentId: primary.id, state: "confirmed", unifiUserId: remote.id });
  own.setInventory([remote]);
  assert.equal(await allocateSyncIdentity(primary, own.adapter), remote.id);
  // The primary's older record does not reserve the partner's contacts.
  const other = harness();
  other.adapter.residents = [primary, partner];
  other.adapter.owners.set(remote.id, [primary.id]);
  other.adapter.attempts.push({ ...legacy, residentId: primary.id, state: "confirmed", unifiUserId: remote.id });
  other.setInventory([remote]);
  let partnerCreates = 0;
  other.adapter.sync = async (id) => { if (id) return id; partnerCreates++; return "partner-remote"; };
  assert.equal(await allocateSyncIdentity(partner, other.adapter), "partner-remote");
  assert.equal(partnerCreates, 1);
});

test("unreadable credentials need no per-user detail reads before creating", async () => {
  const h = harness();
  h.adapter.credentials = { plates: ["ABC123"], pins: ["1234"], nfc: [] };
  const users = Array.from({ length: 50 }, (_, i) => ({ id: `u${i}`, first_name: "X", last_name: `${i}`, pin_code: { token: "masked" } }));
  h.adapter.listUsersStrict = async () => users as never;
  let reads = 0;
  h.adapter.getUser = async () => { reads++; throw new Error("no detail reads expected"); };
  await allocateSyncIdentity(resident, h.adapter);
  assert.equal(reads, 0);
  assert.equal(h.counts().created, 1);
});

function uncertainGate() {
  const h = harness();
  h.adapter.skipIdentityScan = true;
  h.adapter.attempts = [{ ...creationIdentity(resident), residentId: resident.id, state: 'unknown', unifiUserId: null }];
  h.adapter.listUsersStrict = async () => { throw new Error('unexpected full scan'); };
  return h;
}

test('unknown without a match checks the gate then creates once, even across retries', async () => {
  const h = uncertainGate();
  const searches: string[] = [];
  h.adapter.searchUsers = async keyword => { searches.push(keyword); return []; };
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(searches, [resident.email, 'alice smith']);
  assert.equal(h.adapter.attempts[0]?.state, 'confirmed');
  await allocateSyncIdentity(resident, h.adapter);
  assert.deepEqual(h.counts(), { created: 1, updated: 1 });
});

test('unknown with corroborated account reads by ID, links and updates without creating', async () => {
  const h = uncertainGate();
  h.adapter.searchUsers = async () => [remote];
  h.setInventory([remote]);
  assert.equal(await allocateSyncIdentity(resident, h.adapter), remote.id);
  assert.deepEqual(h.counts(), { created: 0, updated: 1 });
  assert.equal(h.adapter.attempts[0]?.state, 'confirmed');
});

test('unavailable search and conflicting ownership do not authorize account writes', async () => {
  const h = uncertainGate();
  h.adapter.searchUsers = async () => { throw new Error('offline'); };
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /offline/);
  h.adapter.searchUsers = async () => [remote];
  h.setInventory([remote]);
  h.adapter.owners.set(remote.id, [2]);
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /IDENTITY_REVIEW_REQUIRED/);
  assert.deepEqual(h.counts(), { created: 0, updated: 0 });
});

test('UniFi email refusal uses targeted lookup without a second POST', async () => {
  const h = uncertainGate();
  h.adapter.attempts = [];
  let posts = 0;
  h.adapter.sync = async id => { if (id) return id; posts++; throw new UnifiAccountConflictError(); };
  h.adapter.searchUsers = async () => [remote];
  h.setInventory([remote]);
  assert.equal(await allocateSyncIdentity(resident, h.adapter), remote.id);
  assert.equal(posts, 1);
});


test('a missing gate name still permits explicit review without automatic takeover', async () => {
  const h = uncertainGate();
  const alias = { ...remote, first_name: '', last_name: '', phone: '' };
  h.setInventory([alias]);
  const searchUsers = async () => [alias];
  h.adapter.searchUsers = searchUsers;
  await assert.rejects(allocateSyncIdentity(resident, h.adapter), /missing a name/);
  assert.deepEqual(h.counts(), {created:0, updated:0});
  const hits = await findGateContacts(resident, {searchUsers, getUser:h.adapter.getUser});
  assert.equal(hits.length,1);
  const candidate = gateCandidate(resident, 1, hits[0]!, false);
  assert.equal(candidate.name,'');
  assert.equal(candidate.email,resident.email);
  const verified = selectedGateAccount([candidate], candidate);
  assert.ok(verified);
  await h.adapter.finalize(verified.accountId, {...h.adapter.attempts[0]!,state:'confirmed',unifiUserId:verified.accountId});
  h.adapter.searchUsers = async()=>{throw new Error('must reuse the link');};
  await allocateSyncIdentity(resident,h.adapter);
  await allocateSyncIdentity(resident,h.adapter);
  assert.deepEqual(h.counts(),{created:0,updated:2});
});

test('review rejects reserved, changed, cross-gate, cross-resident and unlisted accounts', () => {
  const original = gateCandidate(resident, 1, remote, false);
  for (const current of [
    gateCandidate(resident, 1, remote, true),
    gateCandidate(resident, 1, {...remote,phone:''}, false),
    gateCandidate(resident, 2, remote, false),
    gateCandidate({...resident,id:2}, 1, remote, false),
    gateCandidate(resident, 1, {...remote,id:'other'}, false),
  ]) assert.equal(selectedGateAccount([current], original), undefined);
  assert.equal(selectedGateAccount([], original),undefined);
});

test('name alone never offers a link and failed exact reads never prove absence',async()=>{
  const other = {...remote, user_email:'', phone:''};
  const searchUsers = async()=>[other];
  assert.deepEqual(await findGateContacts(resident,{searchUsers,getUser:async()=>other}),[]);
  await assert.rejects(findGateContacts(resident,{searchUsers,getUser:async()=>({...other,id:'wrong'})}),/Invalid gate account/);
});

for (const previous of [false, true]) {
  test(`one Sync handles a shared email on ${previous ? 'an unresolved retry' : 'a new account'} and remembers the gate link`, async () => {
    const h = uncertainGate();
    if (!previous) h.adapter.attempts = [];
    const other = { ...remote, id: 'other', first_name: 'Different', phone: '' };
    const created = { ...remote, id: 'new', user_email: '' };
    h.setInventory([other, created]);
    h.adapter.searchUsers = async () => [other];
    h.adapter.owners.set('other', [99]);
    const writes: Array<[string | null, boolean]> = [];
    h.adapter.sync = async (id, omit = false) => {
      writes.push([id, omit]);
      if (!id && !omit) throw new UnifiAccountConflictError();
      if (!id) assert.ok(h.adapter.attempts[0]?.omittedEmailHash);
      return id ?? created.id;
    };
    assert.equal(await allocateSyncIdentity(resident, h.adapter), created.id);
    assert.equal(h.adapter.attempts[0]?.state, 'confirmed');
    assert.equal(await allocateSyncIdentity(resident, h.adapter), created.id);
    assert.deepEqual(writes, [[null, false], [null, true], ['new', true]]);
    assert.deepEqual(h.adapter.owners.get('other'), [99]);
    await allocateSyncIdentity({ ...resident, email:'corrected@resident.test' }, h.adapter);
    assert.deepEqual(writes.at(-1), ['new', false]);
  });
}

test('ambiguous shared-email create timeout never repeats the fallback blindly', async () => {
  const h = uncertainGate();
  const other = { ...remote, first_name:'Other', phone:'' };
  h.setInventory([other]);
  h.adapter.searchUsers = async () => [other];
  let writes = 0;
  h.adapter.sync = async (_, omit) => {
    writes++;
    if (!omit) throw new UnifiAccountConflictError();
    throw new Error('timeout');
  };
  await assert.rejects(allocateSyncIdentity(resident,h.adapter), /uncertain/);
  await assert.rejects(allocateSyncIdentity(resident,h.adapter), /uncertain/);
  assert.equal(writes,2);
});

test('omission leaves both email fields out of UniFi creation and update payloads', async () => {
  const client = createSiteClient('synthetic', 'synthetic');
  const payloads: object[] = [];
  client.createUser = async payload => { payloads.push(payload); return remote; };
  client.updateUser = async (_, payload) => { payloads.push(payload); return remote; };
  for (const unifiUserId of [null, remote.id]) {
    await client.syncResident({ ...resident, role: 'resident', omitEmail:true, unifiUserId });
  }
  assert.equal(payloads.length,2);
  for (const payload of payloads) {
    assert.equal('email' in payload,false);
    assert.equal('user_email' in payload,false);
  }
});
