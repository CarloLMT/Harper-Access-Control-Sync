import assert from "node:assert/strict";
import test from "node:test";
import { SyncRunInventory } from "./sync-run-inventory";
import { allocateSyncIdentity, type AllocationAdapter } from "./sync-allocation";
import { UnifiAccountConflictError } from "./unifi-account-conflict";
import type { UnifiUser } from "./unifi";

const u = (id: string, extra: Partial<UnifiUser> = {}) => ({ id, first_name: id, last_name: "X", ...extra }) as UnifiUser;

test("a gate is read once per run and reused for every resident", async () => {
  const inv = new SyncRunInventory();
  let reads = 0;
  const read = async () => { reads++; return [u("a"), u("b")]; };
  for (let i = 0; i < 5; i++) assert.equal((await inv.users(1, read, [])).length, 2);
  assert.equal(reads, 1);
  await inv.users(2, read, []);
  assert.equal(reads, 2, "each gate has its own snapshot");
});

test("expired snapshot forces a fresh complete read", async () => {
  let now = 0;
  const inv = new SyncRunInventory(() => now, 1000);
  let reads = 0;
  const read = async () => { reads++; return [u("a")]; };
  await inv.users(1, read, []);
  now = 1001;
  await inv.users(1, read, []);
  assert.equal(reads, 2);
});

test("an account claimed by another sync after the read forces a re-read", async () => {
  const inv = new SyncRunInventory();
  let reads = 0;
  const read = async () => { reads++; return [u("a")]; };
  await inv.users(1, read, ["gone"]); // stale claim that existed at read time is fine
  await inv.users(1, read, ["gone"]);
  assert.equal(reads, 1);
  await inv.users(1, read, ["gone", "new-elsewhere"]);
  assert.equal(reads, 2);
});

test("accounts recorded by the run are visible to later residents; details cached", async () => {
  const inv = new SyncRunInventory();
  await inv.users(1, async () => [u("a")], []);
  inv.record(1, u("created", { user_email: "x@y.test" }));
  const users = await inv.users(1, async () => { throw new Error("should not re-read"); }, ["created"]);
  assert.deepEqual(users.map((x) => x.id).sort(), ["a", "created"]);
  let detailReads = 0;
  await inv.detail(1, "a", async () => { detailReads++; return u("a"); });
  await inv.detail(1, "a", async () => { detailReads++; return u("a"); });
  assert.equal(detailReads, 1);
  inv.invalidate(1);
  assert.equal(inv.has(1), false);
});

test("two residents in one run with the same email: second is caught by the shared snapshot", async () => {
  const inv = new SyncRunInventory();
  let scans = 0, creates = 0;
  const remote: UnifiUser[] = [];
  const mk = (id: number): AllocationAdapter => ({
    storedId: null, owners: new Map(), residents: [], attempts: [],
    getUser: async (x) => remote.find((r) => r.id === x)!,
    listUsersStrict: async (o) => o?.fresh ? remote.slice() : inv.users(1, async () => { scans++; return remote.slice(); }, []),
    saveAttempt: async () => {}, finalize: async () => {},
    sync: async (x) => {
      if (x) return x;
      creates++;
      const user = u(`r${id}`, { first_name: "Sam", last_name: "Lee", user_email: "sam@lee.test" });
      remote.push(user); inv.record(1, user);
      return user.id;
    },
  });
  const a = { id: 1, firstName: "Sam", lastName: "Lee", email: "sam@lee.test", phone: null, address: null };
  await allocateSyncIdentity(a, mk(1));
  // Same person re-registered as a separate local profile not visible locally (e.g. archived elsewhere)
  const b = { ...a, id: 2 };
  const adapterB = mk(2);
  adapterB.owners.set("r1", [1]);
  await assert.rejects(allocateSyncIdentity(b, adapterB), /IDENTITY_REVIEW_REQUIRED/);
  assert.equal(creates, 1);
  assert.equal(scans, 1);
});

test("console duplicate on create recovers with a fresh read, not the snapshot", async () => {
  const inv = new SyncRunInventory();
  const existing = u("hidden", { first_name: "Ann", last_name: "Bo", user_email: "ann@bo.test" });
  await inv.users(1, async () => [], []); // snapshot taken before a manual add
  let freshReads = 0;
  const adapter: AllocationAdapter = {
    storedId: null, owners: new Map(), residents: [], attempts: [],
    getUser: async () => existing,
    listUsersStrict: async (o) => {
      if (o?.fresh) { freshReads++; return inv.replace(1, [existing], []); }
      return inv.users(1, async () => [], []);
    },
    saveAttempt: async () => {}, finalize: async () => {},
    sync: async (x) => { if (x) return x; throw new UnifiAccountConflictError(); },
  };
  const id = await allocateSyncIdentity({ id: 1, firstName: "Ann", lastName: "Bo", email: "ann@bo.test", phone: null, address: null }, adapter);
  assert.equal(id, "hidden");
  assert.equal(freshReads, 1);
});
