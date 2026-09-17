/**
 * UniFi's user license_plates PUT assigns additional credentials (raw string
 * array). Re-sending existing credentials can reject the batch. Read the
 * targeted user's inventory first and never delete/replace manual credentials.
 */
export interface PlateSyncTransport {
  readUser(): Promise<unknown>;
  assignPlate(plate: string): Promise<unknown>;
  pause?(): Promise<void>;
}

type PlateInventory = { active: Set<string>; inactive: Set<string> };
const plateKey = (value: string): string => value.trim().toUpperCase();

export function readUserPlateInventory(response: unknown, userId: string): PlateInventory {
  if (!response || typeof response !== "object") {
    throw new Error("Cannot verify license plates: invalid user response");
  }
  const { code, data } = response as { code?: unknown; data?: unknown };
  if (code !== "SUCCESS" || !data || typeof data !== "object") {
    throw new Error("Cannot verify license plates: user inventory request did not succeed");
  }
  const user = data as { id?: unknown; license_plates?: unknown };
  if (user.id !== userId || !Array.isArray(user.license_plates)) {
    throw new Error("Cannot verify license plates: wrong user or missing plate inventory");
  }
  const active = new Set<string>();
  const inactive = new Set<string>();
  for (const entry of user.license_plates) {
    if (!entry || typeof entry !== "object") {
      throw new Error("Cannot verify license plates: malformed plate credential");
    }
    const { credential, credential_type, credential_status } = entry as Record<string, unknown>;
    if (typeof credential !== "string" || !plateKey(credential)
      || credential_type !== "license"
      || (credential_status !== "active" && credential_status !== "deactivate")) {
      throw new Error("Cannot verify license plates: unreadable plate or credential status");
    }
    (credential_status === "active" ? active : inactive).add(plateKey(credential));
  }
  return { active, inactive };
}

export async function syncVerifiedLicensePlates(
  userId: string,
  expectedPlates: string[],
  transport: PlateSyncTransport,
): Promise<void> {
  const expected = [...new Set(expectedPlates.map(plateKey))];
  if (expected.some((plate) => !plate)) throw new Error("Cannot sync an empty license plate");
  if (expected.length === 0) return;

  const initial = await transport.readUser();
  // UniFi can omit license_plates on a valid user before its first plate is
  // assigned. That is NOT proof of an empty or complete inventory. Permit only
  // additive attempts for the required plates, then demand strict read-back.
  // Null/malformed inventories, wrong users, and failed responses still block.
  const envelope = initial as { code?: unknown; data?: unknown } | null;
  const initialUser = envelope?.data;
  const inventoryOmitted = envelope?.code === "SUCCESS"
    && !!initialUser && typeof initialUser === "object" && !Array.isArray(initialUser)
    && (initialUser as { id?: unknown }).id === userId
    && !Object.hasOwn(initialUser, "license_plates");
  const before = inventoryOmitted ? null : readUserPlateInventory(initial, userId);
  const missing = before ? expected.filter((plate) => !before.active.has(plate)) : expected;
  if (missing.length === 0) return; // Same-user ownership and active status confirmed.

  const failures: string[] = [];
  for (const plate of missing) {
    if (before?.inactive.has(plate)) {
      failures.push(`${plate}: credential is inactive on this user; review it in UniFi`);
      continue;
    }
    // One missing plate per request: one rejection cannot block other additions.
    try {
      const result = await transport.assignPlate(plate);
      const code = result && typeof result === "object"
        ? (result as { code?: unknown }).code : undefined;
      if (code !== "SUCCESS") {
        // Never infer another owner's duplicate from this generic controller code.
        failures.push(`${plate}: controller did not confirm assignment${typeof code === "string" ? ` (${code})` : ""}`);
      }
    } catch {
      // A timed-out write may have completed. Only read-back can settle that.
      failures.push(`${plate}: assignment request failed or timed out`);
    }
  }

  // Bounded read-only retries allow for controller propagation, without another
  // write. Unknown/malformed inventories always fail closed.
  let remaining = missing;
  let readError: string | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await (transport.pause?.() ?? new Promise((resolve) => setTimeout(resolve, 300)));
    try {
      const after = readUserPlateInventory(await transport.readUser(), userId);
      remaining = expected.filter((plate) => !after.active.has(plate));
      if (remaining.length === 0) return;
      readError = undefined;
    } catch (error) {
      readError = error instanceof Error ? error.message : "Plate inventory is unavailable";
    }
  }
  if (readError) {
    throw new Error(`${readError}. License plate sync is unconfirmed, not complete.`);
  }
  throw new Error(
    `License plate sync incomplete: ${expected.length - remaining.length}/${expected.length} expected plates confirmed active. `
    + `Missing or inactive: ${remaining.join(", ")}.`
    + (failures.length ? ` ${failures.join("; ")}.` : " Controller accepted the request but did not return all expected plates."),
  );
}