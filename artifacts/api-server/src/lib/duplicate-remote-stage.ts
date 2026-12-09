import type { UnifiSiteClient, UnifiUser, UnifiPolicy } from "./unifi";
import { confirmsExpectedNfcToken, confirmsExpectedPinToken } from "./unifi-credential-guards";
import { readUserPlateInventory } from "./unifi-license-plates";
import { fingerprint, type Row } from "./duplicate-planner";

export type MergeCredentials = { pins: string[]; nfc: string[]; plates: string[] };
export function confirmsMergeCredentials(user: UnifiUser, credentials: MergeCredentials): boolean {
  const envelope = { code: "SUCCESS", data: user };
  return credentials.pins.every(pin => confirmsExpectedPinToken(envelope, user.id, pin)) &&
    credentials.nfc.every(nfc => confirmsExpectedNfcToken(envelope, user.id, nfc)) &&
    (!credentials.plates.length || credentials.plates.every(p => readUserPlateInventory(envelope, user.id).active.has(p)));
}

/**
 * Checkpoint is awaited BEFORE the first external write. Recovered/uncertain
 * stages do readback only. No deletes, remote-ID rewriting, or reassignment.
 */
export async function applyMergeRemoteTarget(
  client: UnifiSiteClient, target: Row, credentials: MergeCredentials,
  mayWrite: boolean, checkpoint: (step: string, phase: "before" | "returned") => Promise<void>,
): Promise<{ user: UnifiUser; policies: UnifiPolicy[] }> {
  const uid = target.remoteUserId;
  const user = await client.getUser(uid);
  const policies = await client.getUserAccessPoliciesStrict(uid);
  const complete = confirmsMergeCredentials(user, credentials) && target.policyIds.every((p: string) => policies.some(v => v.id === p));
  if (!complete) {
    if (!mayWrite) throw new Error("Recovery readback incomplete. Review controller state; no uncertain write was replayed.");
    if (fingerprint(user) !== fingerprint(target.before) || fingerprint(policies) !== fingerprint(target.beforePolicies))
      throw new Error("Remote evidence changed since preview; refresh the report before any write.");
    const write = async (step: string, action: () => Promise<void>) => {
      await checkpoint(step, "before");
      await action();
      await checkpoint(step, "returned");
    };
    for (const pin of credentials.pins) if (!confirmsExpectedPinToken({ code: "SUCCESS", data: user }, uid, pin))
      await write("pin", async () => { await client.assignPinToUser(uid, pin); });
    for (const nfc of credentials.nfc) if (!confirmsExpectedNfcToken({ code: "SUCCESS", data: user }, uid, nfc))
      await write("nfc", () => client.assignNfcToUser(uid, nfc));
    if (credentials.plates.length) await write("plates", () => client.assignLicensePlates(uid, credentials.plates));
    await write("policies", () => client.assignPoliciesToUser(uid, target.policyIds));
  }
  const after = await client.getUser(uid);
  const assigned = await client.getUserAccessPoliciesStrict(uid);
  if (!confirmsMergeCredentials(after, credentials) || !target.policyIds.every((p: string) => assigned.some(v => v.id === p)))
    throw new Error("Required credentials and all policies were not confirmed by readback.");
  const priorNfc = target.before.nfc_cards ?? [];
  if (!priorNfc.every((n: Row) => confirmsExpectedNfcToken({ code: "SUCCESS", data: after }, uid, n.token)))
    throw new Error("Remote-only NFC preservation unconfirmed.");
  const beforePlates = readUserPlateInventory({ code: "SUCCESS", data: target.before }, uid);
  const afterPlates = readUserPlateInventory({ code: "SUCCESS", data: after }, uid);
  if (![...beforePlates.active].every(p => afterPlates.active.has(p))) throw new Error("Remote-only plate preservation unconfirmed.");
  return { user: after, policies: assigned };
}