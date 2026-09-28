import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { adminPaths, canAccessPath } from "./admin-access";
import { readSession, watchSession } from "./auth-session";

test("dashboard recent activity is queried and rendered only for server-issued admin capability", () => {
  const dashboard = readFileSync("src/pages/dashboard.tsx", "utf8");
  assert.match(dashboard, /const showRecentActivity = user\?\.isAdmin === true/);
  assert.match(dashboard, /useGetRecentActivity\([\s\S]*?\{ query: \{ enabled: showRecentActivity, queryKey: getGetRecentActivityQueryKey\(\{ limit: 5 \}\) \} \}/);
  assert.match(dashboard, /\{showRecentActivity && <Card[\s\S]*?Recent Activity/);
  assert.match(dashboard, /showRecentActivity \? "md:col-span-2 lg:col-span-4" : "md:col-span-2 lg:col-span-7"/);
});

test("all restricted sidebar paths and direct child routes require server-issued admin capability", () => {
  assert.equal(adminPaths.length, 14);
  assert.equal(adminPaths.includes("/duplicates" as typeof adminPaths[number]), false);
  for (const path of adminPaths) {
    assert.equal(canAccessPath({ isAdmin: false }, path), false);
    assert.equal(canAccessPath(null, path), false);
    assert.equal(canAccessPath({ isAdmin: true }, path), true);
    assert.equal(canAccessPath({ isAdmin: false }, `${path}/nested`), false);
    assert.equal(canAccessPath({}, path), false);
  }
});

test("ordinary staff retain basic pages and public registration paths", () => {
  for (const path of ["/", "/residents", "/residents/1", "/pending-registrations", "/tenant-registration", "/amenities-registration"]) {
    assert.equal(canAccessPath({ isAdmin: false }, path), true);
  }
});

test("an already-signed-in legacy session refreshes server capability without logging in again", async () => {
  let payload: Record<string, unknown> = { userId: 1, username: "admin", displayName: "Admin User", role: "staff" };
  let requests = 0;
  const fetcher: typeof fetch = async (url, options) => {
    assert.equal(url, "/api/auth/me");
    assert.equal(options?.cache, "no-store");
    assert.equal(options?.credentials, "include");
    requests++;
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  let current = await readSession(fetcher);
  assert.equal(current?.isAdmin, false, "an old payload must not implicitly grant admin");
  const windowTarget = new EventTarget();
  const documentTarget = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  let interval = () => {};
  let cancelled = false;
  let pending = Promise.resolve();
  const refresh = () => { pending = readSession(fetcher).then(next => { current = next; }); };
  const stop = watchSession(refresh, windowTarget, documentTarget, () => current !== null, (callback, ms) => {
    assert.equal(ms, 60_000);
    interval = callback;
    return () => { cancelled = true; };
  });
  await pending;
  assert.equal(current?.isAdmin, false);
  payload = { ...payload, isAdmin: true };
  windowTarget.dispatchEvent(new Event("focus"));
  await pending;
  assert.equal(current?.isAdmin, true);
  assert.equal(canAccessPath(current, "/sync"), true);

  payload = { ...payload, isAdmin: false };
  interval();
  await pending;
  assert.equal(current?.isAdmin, false, "revoked capability also refreshes");
  payload = { ...payload, isAdmin: true };
  documentTarget.visibilityState = "hidden";
  interval();
  await pending;
  assert.equal(current?.isAdmin, false);
  documentTarget.visibilityState = "visible";
  documentTarget.dispatchEvent(new Event("visibilitychange"));
  await pending;
  assert.equal(current?.isAdmin, true);
  stop();
  assert.equal(cancelled, true);
  const previousRequests = requests;
  windowTarget.dispatchEvent(new Event("focus"));
  documentTarget.dispatchEvent(new Event("visibilitychange"));
  await pending;
  assert.equal(requests, previousRequests);
});

test("session refresh never derives admin from display name, role or username", async () => {
  const user = await readSession(async () => new Response(JSON.stringify({
    userId: 3, username: "Manager", displayName: "Admin User", role: "staff", isAdmin: false,
  })));
  assert.equal(user?.isAdmin, false);
  assert.equal(canAccessPath(user, "/users"), false);
  assert.equal(await readSession(async () => new Response(null, { status: 401 })), null);
});

test("periodic 401 clears an existing admin session and removes management capability", async () => {
  const windowTarget = new EventTarget();
  const documentTarget = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  let authorized = true;
  let requests = 0;
  const fetcher: typeof fetch = async () => {
    requests++;
    return authorized
      ? new Response(JSON.stringify({ userId: 1, role: "staff", isAdmin: true }))
      : new Response(null, { status: 401 });
  };
  let user = await readSession(fetcher);
  let pending = Promise.resolve();
  let tick = () => {};
  const stop = watchSession(() => {
    pending = readSession(fetcher).then(next => { user = next; });
  }, windowTarget, documentTarget, () => user !== null, callback => {
    tick = callback;
    return () => {};
  });
  await pending;
  assert.equal(canAccessPath(user, "/users"), true);
  authorized = false;
  tick();
  await pending;
  assert.equal(user, null);
  assert.equal(canAccessPath(user, "/users"), false);
  const signedOutRequests = requests;
  tick();
  await pending;
  assert.equal(requests, signedOutRequests, "signed-out sessions are not kept alive by polling");
  stop();
});