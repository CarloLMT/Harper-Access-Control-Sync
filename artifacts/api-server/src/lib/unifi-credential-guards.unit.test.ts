import assert from "node:assert/strict";
import test from "node:test";
import {
  confirmsExpectedNfcToken,
  confirmsExpectedPinToken,
} from "./unifi-credential-guards";

const response = {
  code: "SUCCESS",
  data: {
    id: "target-user",
    nfc_cards: [{ token: "AA10bc", alias: "Gate card" }],
    pin_code: { token: "4826" },
  },
};

test("confirms credentials only on the target user", () => {
  assert.equal(confirmsExpectedPinToken(response, "target-user", "4826"), true);
  assert.equal(confirmsExpectedNfcToken(response, "target-user", "aa10BC"), true);
  assert.equal(confirmsExpectedPinToken(response, "other-user", "4826"), false);
  assert.equal(confirmsExpectedNfcToken(response, "other-user", "AA10bc"), false);
});

test("rejects wrong PIN and NFC tokens", () => {
  assert.equal(confirmsExpectedPinToken(response, "target-user", "4827"), false);
  assert.equal(confirmsExpectedNfcToken(response, "target-user", "AA10bd"), false);
});

test("does not treat a hashed PIN as a confirmed plaintext PIN", () => {
  const hashed = {
    code: "SUCCESS",
    data: {
      id: "target-user",
      pin_code: { token: "$2b$10$stored-one-way-value" },
    },
  };

  assert.equal(confirmsExpectedPinToken(hashed, "target-user", "4826"), false);
});

test("rejects malformed NFC arrays instead of accepting a readable entry", () => {
  const malformedResponses = [
    { code: "SUCCESS", data: { id: "target-user", nfc_cards: "AA10bc" } },
    { code: "SUCCESS", data: { id: "target-user", nfc_cards: [null] } },
    {
      code: "SUCCESS",
      data: {
        id: "target-user",
        nfc_cards: [{ token: "AA10bc" }, { alias: "Missing token" }],
      },
    },
  ];

  for (const malformed of malformedResponses) {
    assert.equal(confirmsExpectedNfcToken(malformed, "target-user", "AA10bc"), false);
  }
});

test("rejects failed and malformed envelopes", () => {
  const invalidResponses = [
    undefined,
    { code: "FAILED", data: response.data },
    { code: "SUCCESS" },
    { code: "SUCCESS", data: [] },
    { code: "SUCCESS", data: { id: "target-user", pin_code: "4826" } },
  ];

  for (const invalid of invalidResponses) {
    assert.equal(confirmsExpectedPinToken(invalid, "target-user", "4826"), false);
  }
});