import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Request, Response } from "express";
import { isBuiltinAdmin, requiresAdmin } from "./admin-access";
import { adminManagementGuard } from "../middleware/admin";

process.env.PORTAL_ADMIN_USER_ID = "1";
process.env.PORTAL_ADMIN_USERNAME = "admin";
const admin = { userId: 1, username: "admin", role: "staff" as const, displayName: "Changed name", iat: 1 };
const staff = { ...admin, userId: 3, username: "Manager", displayName: "Admin User" };
const endpoints = [
  ["GET", "/sync/status"], ["POST", "/sync/residents"], ["GET", "/sync/east-gate-catch-up"],
  ["GET", "/plate-push"], ["POST", "/sync/intercom"], ["GET", "/reports/gate-activity"],
  ["GET", "/duplicates/reports"], ["GET", "/activity"], ["GET", "/tickets"],
  ["GET", "/auth/pool-registrations"], ["DELETE", "/auth/pool-registrations/1"],
  ["GET", "/tenants"], ["GET", "/tenants/1/lease-document"], ["POST", "/import/residents"],
  ["GET", "/sync/download/bridge"], ["GET", "/backup/list"], ["POST", "/backup/restore"],
  ["GET", "/auth/users"], ["PATCH", "/auth/users/1"], ["POST", "/sites"],
  ["POST", "/groups"], ["PATCH", "/access-policies/1"], ["POST", "/admin/trigger-lease-enforcer"],
  ["POST", "/residents/bulk-assign-policies"], ["GET", "/events"],
];

test("only the deployment-pinned principal is admin; missing configuration fails closed", () => {
  assert.equal(isBuiltinAdmin(admin), true);
  for (const user of [staff, { ...admin, userId: 8 }, { ...admin, username: "other" }, { ...admin, role: "board" }, null]) {
    assert.equal(isBuiltinAdmin(user), false);
  }
  delete process.env.PORTAL_ADMIN_USER_ID;
  assert.equal(isBuiltinAdmin(admin), false);
  process.env.PORTAL_ADMIN_USER_ID = "1";
});

test("API middleware blocks unauthenticated and ordinary staff before handlers, permits admin", () => {
  for (const [method, path] of endpoints) {
    assert.equal(requiresAdmin(method!, path!), true, path);
    for (const [user, expected] of [[undefined, 401], [staff, 403], [admin, 204]] as const) {
      let status = 0;
      const res = { status(code: number) { status = code; return this; }, json() {} } as unknown as Response;
      adminManagementGuard({ method, path, authUser: user } as Request, res, () => { status = 204; });
      assert.equal(status, expected, `${method} ${path}`);
    }
  }
});

test("public submissions and basic resident dependencies are not made admin-only", () => {
  for (const [method, path] of [
    ["POST", "/auth/residents/register"], ["POST", "/auth/tenants/register"],
    ["POST", "/auth/pool-registration"], ["POST", "/auth/tenants/renew"],
    ["GET", "/sites"], ["GET", "/groups"], ["GET", "/access-policies"],
    ["GET", "/residents"], ["PATCH", "/residents/1"], ["POST", "/residents/1/groups"],
    ["GET", "/dashboard/stats"],
  ]) assert.equal(requiresAdmin(method!, path!), false, path);
});

test("navigation and direct route guard share restrictions including child URLs", () => {
  const app = readFileSync("../resident-portal/src/App.tsx", "utf8");
  const layout = readFileSync("../resident-portal/src/components/layout.tsx", "utf8");
  const routes = readFileSync("src/routes/index.ts", "utf8");
  const authRoutes = readFileSync("src/routes/auth.ts", "utf8");
  assert.match(app, /if \(!canAccessPath\(user, location\)\)/);
  assert.doesNotMatch(app, /sessionStorage\.getItem\("backupRestoreJobId"\)/);
  assert.match(layout, /\.filter\(item => canAccessPath\(user, item.href\)\)/);
  assert.equal((layout.match(/navItems\.map/g) ?? []).length, 2);
  assert.doesNotMatch(layout, /href: "\/duplicates"/, "shared desktop/mobile navigation excludes duplicates");
  assert.doesNotMatch(app, /path="\/duplicates"|DuplicatesPage/, "old URL reaches NotFound, not the removed page");
  const residents = readFileSync("../resident-portal/src/pages/residents/index.tsx", "utf8");
  assert.doesNotMatch(residents, /href="\/duplicates"/);
  assert.ok(routes.indexOf("router.use(adminManagementGuard)") < routes.indexOf("router.use(authRouter)"));
  const me = authRoutes.slice(authRoutes.indexOf('router.get("/auth/me"'), authRoutes.indexOf("// ─── User management"));
  assert.match(me, /isAdmin: isBuiltinAdmin\(u\)/, "legacy tokens get a freshly derived capability");
  assert.match(me, /Cache-Control", "no-store"/);
});

test("background authentication cannot overwrite a newer session cookie or cache principal-scoped responses", () => {
  const middleware = readFileSync("src/middleware/auth.ts", "utf8");
  assert.doesNotMatch(middleware, /res\.cookie\(/, "only explicit login/setup may write the session cookie");
  assert.match(middleware, /Cache-Control", "no-store"/);
});

test("setup rechecks under a table lock and the only administrator cannot be removed", () => {
  const authRoutes = readFileSync("src/routes/auth.ts", "utf8");
  const setup = authRoutes.slice(authRoutes.indexOf('router.post("/auth/setup"'), authRoutes.indexOf('// POST /auth/login'));
  assert.match(setup, /db\.transaction/);
  assert.match(setup, /LOCK TABLE .* IN EXCLUSIVE MODE/);
  assert.match(setup, /currentCount > 0/);
  assert.ok(setup.indexOf("currentCount > 0") < setup.indexOf("tx.insert(usersTable)"));
  assert.match(authRoutes, /The built-in administrator cannot be deactivated/);
  assert.match(authRoutes, /The built-in administrator cannot be deleted/);
});