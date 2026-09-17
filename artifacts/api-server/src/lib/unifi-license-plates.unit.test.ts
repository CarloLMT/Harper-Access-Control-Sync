import test from "node:test";
import assert from "node:assert/strict";
import { readUserPlateInventory, syncVerifiedLicensePlates } from "./unifi-license-plates";

const userId = "test-user";
const expected = ["TEST1", "TEST2", "TEST3"];
const snapshot = (plates: string[], overrides: Record<string, unknown> = {}) => ({
  code: "SUCCESS",
  data: {
    id: userId,
    license_plates: plates.map((credential) => ({
      id: `id-${credential}`, credential, credential_type: "license", credential_status: "active",
    })),
    ...overrides,
  },
});
const pause = async () => {};

test("two existing plates: sends only the third, and verifies all three", async () => {
  const stored = ["TEST1", "TEST2", "MANUAL"];
  const sent: string[] = [];
  await syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => snapshot(stored),
    assignPlate: async (plate) => {
      assert.ok(!stored.includes(plate), "must not resend an existing credential");
      sent.push(plate);
      stored.push(plate);
      return { code: "SUCCESS" };
    },
    pause,
  });
  assert.deepEqual(sent, ["TEST3"]);
  assert.deepEqual(stored, [...expected.slice(0, 2), "MANUAL", "TEST3"]);
});

test("an already-complete retry does not write or remove manual plates", async () => {
  await syncVerifiedLicensePlates(userId, [...expected, "TEST1"], {
    readUser: async () => snapshot([...expected, "EXTRA"]),
    assignPlate: async () => assert.fail("no assignment needed"),
    pause,
  });
});

test("an accepted upload that still leaves a missing plate cannot be green", async () => {
  let reads = 0;
  await assert.rejects(syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => { reads++; return snapshot(["TEST1", "TEST2"]); },
    assignPlate: async () => ({ code: "SUCCESS" }),
    pause,
  }), /2\/3.*Missing or inactive: TEST3/);
  assert.equal(reads, 4, "one initial read and at most three confirmations");
});

test("an already-exists rejection is not proof of same-user ownership", async () => {
  await assert.rejects(syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => snapshot(["TEST1", "TEST2"]),
    assignPlate: async () => ({ code: "CODE_CREDS_LICENSE_PLATE_ALREADY_EXIST" }),
    pause,
  }), /TEST3.*CODE_CREDS_LICENSE_PLATE_ALREADY_EXIST/);
});

test("a duplicate race is satisfied only by same-user read-back", async () => {
  let added = false;
  await syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => snapshot(added ? expected : ["TEST1", "TEST2"]),
    assignPlate: async () => { added = true; return { code: "CODE_CREDS_LICENSE_PLATE_ALREADY_EXIST" }; },
    pause,
  });
});

test("a rejected plate does not prevent trying another missing plate", async () => {
  const stored = ["TEST1"];
  const sent: string[] = [];
  await assert.rejects(syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => snapshot(stored),
    assignPlate: async (plate) => {
      sent.push(plate);
      if (plate === "TEST2") return { code: "CODE_CREDS_LICENSE_PLATE_ALREADY_EXIST" };
      stored.push(plate);
      return { code: "SUCCESS" };
    },
    pause,
  }), /2\/3.*Missing or inactive: TEST2/);
  assert.deepEqual(sent, ["TEST2", "TEST3"]);
});

test("wrong user, API error, and malformed credentials block writes", async () => {
  for (const response of [
    snapshot([], { id: "other-user" }),
    { ...snapshot([]), code: "CODE_SYSTEM_ERROR" },
    { code: "SUCCESS", data: { id: "other-user" } },
    snapshot([], { license_plates: [{}] }),
    snapshot([], { license_plates: null }),
  ]) {
    await assert.rejects(syncVerifiedLicensePlates(userId, expected, {
      readUser: async () => response,
      assignPlate: async () => assert.fail("cannot write from an unknown inventory"),
      pause,
    }), /Cannot verify license plates/);
  }
});

test("a valid user with an omitted plate list can receive its first plates, then must pass read-back", async () => {
  const stored: string[] = [];
  const sent: string[] = [];
  await syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => stored.length ? snapshot(stored) : { code: "SUCCESS", data: { id: userId } },
    assignPlate: async plate => { sent.push(plate); stored.push(plate); return { code: "SUCCESS" }; },
    pause,
  });
  assert.deepEqual(sent, expected);
  assert.deepEqual(stored, expected);
});

test("an omitted list is never treated as verified empty or complete", async () => {
  let reads = 0;
  const sent: string[] = [];
  await assert.rejects(syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => { reads++; return { code: "SUCCESS", data: { id: userId } }; },
    assignPlate: async plate => { sent.push(plate); return { code: "SUCCESS" }; },
    pause,
  }), /unconfirmed, not complete/);
  assert.equal(reads, 4);
  assert.deepEqual(sent, expected);
  assert.throws(() => readUserPlateInventory({ code: "SUCCESS", data: { id: userId } }, userId), /Cannot verify/);
});

test("an omitted initial list still preserves console extras and requires same-user ownership after duplicates", async () => {
  let reads = 0;
  const stored = ["TEST1", "MANUAL"];
  await syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => ++reads === 1 ? { code: "SUCCESS", data: { id: userId } } : snapshot(stored),
    assignPlate: async plate => {
      if (stored.includes(plate)) return { code: "CODE_CREDS_LICENSE_PLATE_ALREADY_EXIST" };
      stored.push(plate); return { code: "SUCCESS" };
    },
    pause,
  });
  assert.deepEqual(stored, ["TEST1", "MANUAL", "TEST2", "TEST3"]);
});

test("an inactive credential never counts as complete or gets reassigned", async () => {
  const response = snapshot(expected);
  response.data.license_plates[2]!.credential_status = "deactivate";
  await assert.rejects(syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => response,
    assignPlate: async () => assert.fail("do not reassign an inactive credential"),
    pause,
  }), /TEST3.*inactive/);
});

test("a successful write followed by unavailable inventory is unconfirmed", async () => {
  let reads = 0;
  await assert.rejects(syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => ++reads === 1 ? snapshot(["TEST1", "TEST2"]) : undefined,
    assignPlate: async () => ({ code: "SUCCESS" }),
    pause,
  }), /unconfirmed, not complete/);
});

test("a timed-out write can be confirmed without writing it again", async () => {
  let written = false;
  let writes = 0;
  await syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => snapshot(written ? expected : ["TEST1", "TEST2"]),
    assignPlate: async () => { written = true; writes++; throw new Error("timeout"); },
    pause,
  });
  assert.equal(writes, 1);
});

test("read-back retries are bounded and allow delayed propagation", async () => {
  let reads = 0;
  await syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => snapshot(++reads >= 3 ? expected : ["TEST1", "TEST2"]),
    assignPlate: async () => ({ code: "SUCCESS" }),
    pause,
  });
  assert.equal(reads, 3);
});

test("read-back verifies every expected plate, including previously present ones", async () => {
  let written = false;
  await assert.rejects(syncVerifiedLicensePlates(userId, expected, {
    readUser: async () => snapshot(written ? ["TEST2", "TEST3"] : ["TEST1", "TEST2"]),
    assignPlate: async () => { written = true; return { code: "SUCCESS" }; },
    pause,
  }), /Missing or inactive: TEST1/);
});

test("credential values must be explicit license entries with known status", () => {
  assert.throws(() => readUserPlateInventory(snapshot([], {
    license_plates: [{ credential: "TEST1", credential_type: "nfc", credential_status: "active" }],
  }), userId), /unreadable/);
});