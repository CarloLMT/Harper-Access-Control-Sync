import assert from "node:assert/strict";
import test from "node:test";
import { allocateSyncIdentity, type AllocationAdapter, type CreationAttempt } from "./sync-allocation";
import { createSiteClient, type UnifiUser } from "./unifi";
import { withSyncSiteLock } from "./sync-site-lock";

const resident = { id: 1, firstName: "Alice", lastName: "Smith", email: "alice@resident.test", phone: "5551234567", address: null };
const remote = { id: "remote", first_name: "Alice", last_name: "Smith", user_email: resident.email, phone: resident.phone };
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