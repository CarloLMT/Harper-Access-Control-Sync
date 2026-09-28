import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { requiresAdmin } from "../lib/admin-access";

test("dashboard activity handler returns no logs or DB query for ordinary staff, but returns admin logs", async () => {
  // The pool is never connected: the handler receives an in-memory activity loader.
  process.env.DATABASE_URL = "postgres://unused:unused@127.0.0.1:1/unused";
  process.env.PORTAL_ADMIN_USER_ID = "1";
  process.env.PORTAL_ADMIN_USERNAME = "admin";
  const { createDashboardActivityHandler } = await import("./dashboard");
  const logs = [{ id: 12, entityName: "Example" }] as unknown as Awaited<
    ReturnType<NonNullable<Parameters<typeof createDashboardActivityHandler>[0]>>
  >;
  let queries = 0;
  const handler = createDashboardActivityHandler(async limit => {
    queries++;
    assert.equal(limit, 5);
    return logs;
  });
  async function request(authUser?: Request["authUser"]) {
    let status = 200;
    let body: unknown;
    const res = {
      status(code: number) { status = code; return this; },
      json(value: unknown) { body = value; return this; },
    } as unknown as Response;
    await handler({ authUser, query: { limit: "5" } } as unknown as Request, res);
    return { status, body };
  }
  const admin = { userId: 1, username: "admin", role: "staff" as const, displayName: "Admin", iat: 1 };
  assert.deepEqual(await request(), { status: 401, body: { error: "Authentication required" } });
  assert.deepEqual(await request({ ...admin, userId: 2, username: "Manager" }), { status: 200, body: [] });
  assert.deepEqual(await request({ ...admin, role: "board" }), { status: 200, body: [] });
  assert.equal(queries, 0);
  assert.deepEqual(await request(admin), { status: 200, body: logs });
  assert.equal(queries, 1);
  assert.equal(requiresAdmin("GET", "/activity"), true, "separate audit feed remains admin-only");
});