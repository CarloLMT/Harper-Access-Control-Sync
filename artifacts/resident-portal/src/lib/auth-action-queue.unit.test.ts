import { test } from "node:test";
import assert from "node:assert/strict";
import { AuthActionQueue } from "./auth-action-queue";

test("login, logout and new login cannot reorder cookie writes", async () => {
  const queue = new AuthActionQueue();
  let finishLogin!: () => void;
  const delayed = new Promise<void>(resolve => { finishLogin = resolve; });
  const writes: string[] = [];
  const first = queue.run(async () => { await delayed; writes.push("old login"); });
  const logout = queue.run(async () => { writes.push("logout"); });
  const last = queue.run(async () => { writes.push("new login"); });
  assert.equal(queue.pending, 3, "refresh must stay suppressed for the whole queue");
  await Promise.resolve();
  assert.deepEqual(writes, []);
  finishLogin();
  await Promise.all([first, logout, last]);
  assert.deepEqual(writes, ["old login", "logout", "new login"]);
  assert.equal(queue.pending, 0);
});

test("a failed auth action surfaces its error but cannot strand logout", async () => {
  const queue = new AuthActionQueue();
  const failed = queue.run(async () => { throw new Error("Network unavailable"); });
  let loggedOut = false;
  const logout = queue.run(async () => { loggedOut = true; });
  await assert.rejects(failed, /Network unavailable/);
  await logout;
  assert.equal(loggedOut, true);
  assert.equal(queue.pending, 0);
});