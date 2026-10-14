import assert from "node:assert/strict";
import test from "node:test";
import https from "node:https";
import { EventEmitter } from "node:events";
import { createSiteClient } from "./unifi";
import { UnifiAccountConflictError } from "./unifi-account-conflict";

test("real site client classifies duplicate responses on HTTP 200 and 409 without replaying POST", async (t) => {
  for (const status of [200, 409]) {
    let calls = 0;
    const stub = t.mock.method(https, "request", (_options: unknown, callback: (res: unknown) => void) => {
      calls++;
      const request = new EventEmitter() as EventEmitter & { write: () => void; end: () => void };
      request.write = () => {};
      request.end = () => {
        const response = Object.assign(new EventEmitter(), { statusCode: status, headers: {} });
        callback(response);
        response.emit("data", Buffer.from(JSON.stringify({ code: "CODE_ADMIN_EMAIL_EXIST" })));
        response.emit("end");
      };
      return request;
    });
    // Explicit synthetic host: test never reads or contacts configured hosts.
    const client = createSiteClient("synthetic", "synthetic", "synthetic.invalid");
    await assert.rejects(client.createUser({ first_name: "Synthetic", last_name: "Test" } as never), UnifiAccountConflictError);
    assert.equal(calls, 1);
    stub.mock.restore();
  }
});
