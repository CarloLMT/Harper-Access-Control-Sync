import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  beginMaintenance,
  isMaintenanceActive,
  maintenanceMiddleware,
  runBackgroundOperation,
} from "./dev-maintenance";

test("maintenance gate blocks background work until released", async () => {
  const release = await beginMaintenance();
  assert.equal(isMaintenanceActive(), true);
  let invoked = false;
  assert.equal(await runBackgroundOperation("blocked", async () => { invoked = true; }), undefined);
  assert.equal(invoked, false);
  release();
  assert.equal(isMaintenanceActive(), false);
});

test("maintenance refuses while tracked background work is active", async () => {
  let finish!: () => void;
  const active = runBackgroundOperation("test operation", () => new Promise<void>((resolve) => {
    finish = resolve;
  }));
  await assert.rejects(beginMaintenance(), /background operation/);
  finish();
  await active;
});

test("maintenance waits for an active API request to drain", async () => {
  const response = new EventEmitter() as EventEmitter & {
    writableFinished: boolean;
    status: () => unknown;
    json: () => unknown;
  };
  response.writableFinished = false;
  response.status = () => response;
  response.json = () => response;
  maintenanceMiddleware(
    { originalUrl: "/api/residents", url: "/api/residents" } as never,
    response as never,
    () => {},
  );
  let acquired = false;
  const pending = beginMaintenance().then((release) => {
    acquired = true;
    return release;
  });
  await Promise.resolve();
  assert.equal(acquired, false);
  response.emit("finish");
  response.writableFinished = true;
  response.emit("close");
  const release = await pending;
  assert.equal(acquired, true);
  release();
});

test("restore status endpoint remains available during maintenance", async () => {
  const release = await beginMaintenance();
  let nextCalled = false;
  maintenanceMiddleware(
    { originalUrl: "/api/backup/restore-status", url: "/api/backup/restore-status" } as never,
    {} as never,
    () => { nextCalled = true; },
  );
  assert.equal(nextCalled, true);
  release();
});

test("restore POST is untracked normally but blocked during maintenance", async () => {
  let nextCalled = false;
  maintenanceMiddleware(
    { originalUrl: "/api/backup/restore", url: "/api/backup/restore" } as never,
    {} as never,
    () => { nextCalled = true; },
  );
  assert.equal(nextCalled, true);

  const release = await beginMaintenance();
  let statusCode = 0;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json() { return this; },
  };
  maintenanceMiddleware(
    { originalUrl: "/api/backup/restore", url: "/api/backup/restore" } as never,
    response as never,
    () => assert.fail("restore POST must not pass while maintenance is active"),
  );
  assert.equal(statusCode, 503);
  release();
});

test("an aborted request fails maintenance closed", async () => {
  const response = new EventEmitter() as EventEmitter & {
    writableFinished: boolean;
    status: () => unknown;
    json: () => unknown;
  };
  response.writableFinished = false;
  response.status = () => response;
  response.json = () => response;
  maintenanceMiddleware(
    { originalUrl: "/api/residents", url: "/api/residents" } as never,
    response as never,
    () => {},
  );
  response.emit("close");
  await assert.rejects(beginMaintenance(), /Restart the server/);
});