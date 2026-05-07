import { logger } from "./logger";
import https from "node:https";

const UNIFI_HOST = process.env.UNIFI_HOST;
const UNIFI_API_TOKEN = process.env.UNIFI_API_TOKEN;

// UniFi controllers use self-signed TLS certs — skip verification
const tlsAgent = new https.Agent({ rejectUnauthorized: false });

function getBaseUrl(): string {
  if (!UNIFI_HOST) throw new Error("UNIFI_HOST is not configured");
  const host = UNIFI_HOST.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return `https://${host}`;
}

async function unifiRequest<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  if (!UNIFI_API_TOKEN) throw new Error("UNIFI_API_TOKEN is not configured");

  const url = `${getBaseUrl()}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-API-KEY": UNIFI_API_TOKEN,
    },
    body: body ? JSON.stringify(body) : undefined,
    // @ts-expect-error — Node.js fetch accepts agent for self-signed cert bypass
    agent: tlsAgent,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`UniFi API ${method} ${path} → ${res.status}: ${text}`);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export function isUnifiConfigured(): boolean {
  return !!(UNIFI_HOST && UNIFI_API_TOKEN);
}

export interface UnifiUserPayload {
  first_name: string;
  last_name: string;
  email?: string;
  employee_number?: string;
  user_type?: string;
}

export interface UnifiUser {
  id: string;
  first_name: string;
  last_name: string;
  email?: string;
}

export interface UnifiPolicy {
  id: string;
  name: string;
  description?: string;
}

// ─── Users ───────────────────────────────────────────────────────────────────

export async function createUnifiUser(payload: UnifiUserPayload): Promise<UnifiUser> {
  const result = await unifiRequest<{ data: UnifiUser }>("POST", "/api/v1/developer/users", payload);
  return result.data;
}

export async function updateUnifiUser(unifiUserId: string, payload: Partial<UnifiUserPayload>): Promise<UnifiUser> {
  const result = await unifiRequest<{ data: UnifiUser }>("PUT", `/api/v1/developer/users/${unifiUserId}`, payload);
  return result.data;
}

export async function deleteUnifiUser(unifiUserId: string): Promise<void> {
  await unifiRequest<void>("DELETE", `/api/v1/developer/users/${unifiUserId}`);
}

// ─── Access Policies ─────────────────────────────────────────────────────────

export async function fetchUnifiPolicies(): Promise<UnifiPolicy[]> {
  const result = await unifiRequest<{ data: UnifiPolicy[] }>("GET", "/api/v1/developer/access-policies");
  return result.data ?? [];
}

export async function assignPolicyToUnifiUser(unifiUserId: string, policyId: string): Promise<void> {
  await unifiRequest<void>("PUT", `/api/v1/developer/users/${unifiUserId}/access-policies`, {
    access_policy_ids: [policyId],
  });
}

// ─── Credentials ─────────────────────────────────────────────────────────────

export async function assignPinToUnifiUser(unifiUserId: string, pin: string): Promise<void> {
  await unifiRequest<void>("PUT", `/api/v1/developer/users/${unifiUserId}/credentials/pin-code`, {
    pin_code: pin,
  });
}

export async function assignNfcToUnifiUser(unifiUserId: string, token: string): Promise<void> {
  await unifiRequest<void>("POST", `/api/v1/developer/users/${unifiUserId}/credentials/nfc-cards`, {
    token,
  });
}

// ─── License Plates ──────────────────────────────────────────────────────────

export async function assignLicensePlatesToUnifiUser(unifiUserId: string, plates: string[]): Promise<void> {
  await unifiRequest<void>("PUT", `/api/v1/developer/users/${unifiUserId}/credentials/license-plates`, {
    license_plate_numbers: plates,
  });
}

export async function syncResidentToUnifi(resident: {
  unifiUserId?: string | null;
  firstName: string;
  lastName: string;
  email: string;
  role: string;
}): Promise<string> {
  const payload: UnifiUserPayload = {
    first_name: resident.firstName,
    last_name: resident.lastName,
    email: resident.email,
    user_type: "EMPLOYEE",
  };

  if (resident.unifiUserId) {
    await updateUnifiUser(resident.unifiUserId, payload);
    logger.info({ unifiUserId: resident.unifiUserId }, "Updated UniFi user");
    return resident.unifiUserId;
  } else {
    const user = await createUnifiUser(payload);
    logger.info({ unifiUserId: user.id }, "Created UniFi user");
    return user.id;
  }
}
