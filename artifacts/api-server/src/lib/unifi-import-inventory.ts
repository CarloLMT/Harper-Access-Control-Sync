import type { UnifiUser } from "./unifi";

// Null means UniFi did not provide a verifiable inventory, NOT that the user
// has no credentials. A present empty array or null PIN is a confirmed absence.
export type ImportCredentialInventory = {
  nfcTokens: string[] | null;
  pinToken: string | null;
  pinAvailable: boolean;
  touchPassId: string | null;
  touchPassStatus: string | null;
  touchPassAvailable: boolean;
  licensePlates: string[] | null;
  inactiveLicensePlates: string[] | null;
};

function tokens(cards: unknown): string[] | null {
  if (!Array.isArray(cards)) return null;
  if (cards.some(card => !card || typeof card !== "object" ||
      typeof card.token !== "string" || !card.token.trim())) return null;
  return [...new Set(cards.map(card => card.token as string))];
}

export function projectImportCredentialInventory(user: UnifiUser): ImportCredentialInventory {
  const nfcTokens = tokens(user.nfc_cards);
  const pinAvailable = Object.hasOwn(user, "pin_code") &&
    (user.pin_code === null || typeof user.pin_code?.token === "string" && !!user.pin_code.token);
  const touchPassAvailable = Object.hasOwn(user, "touch_pass") &&
    (user.touch_pass === null || typeof user.touch_pass?.id === "string" && !!user.touch_pass.id);
  let licensePlates: string[] | null = null;
  let inactiveLicensePlates: string[] | null = null;
  if (Array.isArray(user.license_plates)) {
    const active: string[] = [];
    const inactive: string[] = [];
    let valid = true;
    for (const record of user.license_plates) {
      if (!record || typeof record !== "object" ||
          typeof record.credential !== "string" || !record.credential.trim() ||
          record.credential_type !== "license" ||
          !["active", "deactivate"].includes(record.credential_status)) {
        valid = false;
        break;
      }
      (record.credential_status === "active" ? active : inactive).push(record.credential);
    }
    if (valid) {
      licensePlates = [...new Set(active)];
      inactiveLicensePlates = [...new Set(inactive)];
    }
  }
  return {
    nfcTokens,
    pinToken: pinAvailable ? user.pin_code?.token ?? null : null,
    pinAvailable,
    touchPassId: touchPassAvailable ? user.touch_pass?.id ?? null : null,
    touchPassStatus: touchPassAvailable ? user.touch_pass?.status ?? null : null,
    touchPassAvailable,
    licensePlates,
    inactiveLicensePlates,
  };
}

export function inventoryNeedsDetail(user: UnifiUser): boolean {
  const inventory = projectImportCredentialInventory(user);
  return inventory.nfcTokens === null || !inventory.pinAvailable || !inventory.touchPassAvailable ||
    inventory.licensePlates === null;
}