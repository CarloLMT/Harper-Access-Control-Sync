type UnifiUserCredentialEnvelope = {
  code?: unknown;
  data?: unknown;
};

function readTargetUser(
  response: unknown,
  expectedUserId: string,
): Record<string, unknown> | undefined {
  if (
    !response
    || typeof response !== "object"
    || typeof expectedUserId !== "string"
    || expectedUserId.length === 0
  ) {
    return undefined;
  }

  const { code, data } = response as UnifiUserCredentialEnvelope;
  if (
    code !== "SUCCESS"
    || !data
    || typeof data !== "object"
    || Array.isArray(data)
  ) {
    return undefined;
  }

  const user = data as Record<string, unknown>;
  return user.id === expectedUserId ? user : undefined;
}

/**
 * Confirms only a plaintext PIN token returned for the requested user.
 *
 * UniFi may return a one-way hash instead of plaintext. A hash cannot prove
 * equality to the expected PIN without guessing controller hash semantics, so
 * this guard deliberately accepts only an exact string match.
 */
export function confirmsExpectedPinToken(
  response: unknown,
  expectedUserId: string,
  expectedPinToken: string,
): boolean {
  if (typeof expectedPinToken !== "string" || expectedPinToken.length === 0) {
    return false;
  }

  const user = readTargetUser(response, expectedUserId);
  if (!user || !user.pin_code || typeof user.pin_code !== "object" || Array.isArray(user.pin_code)) {
    return false;
  }

  const token = (user.pin_code as Record<string, unknown>).token;
  return typeof token === "string" && token === expectedPinToken;
}

/**
 * Confirms an exact NFC token (with case ignored) only on the requested user.
 * The complete card collection must be readable; malformed entries fail closed.
 */
export function confirmsExpectedNfcToken(
  response: unknown,
  expectedUserId: string,
  expectedNfcToken: string,
): boolean {
  if (typeof expectedNfcToken !== "string" || expectedNfcToken.length === 0) {
    return false;
  }

  const user = readTargetUser(response, expectedUserId);
  if (!user || !Array.isArray(user.nfc_cards)) {
    return false;
  }

  const tokens: string[] = [];
  for (const card of user.nfc_cards) {
    if (!card || typeof card !== "object" || Array.isArray(card)) {
      return false;
    }
    const { token } = card as Record<string, unknown>;
    if (typeof token !== "string" || token.length === 0) {
      return false;
    }
    tokens.push(token);
  }

  const expectedKey = expectedNfcToken.toLocaleLowerCase("en-US");
  return tokens.some((token) => token.toLocaleLowerCase("en-US") === expectedKey);
}