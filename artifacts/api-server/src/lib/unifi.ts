import { logger } from "./logger";

const UNIFI_HOST = process.env.UNIFI_HOST;
const UNIFI_API_TOKEN = process.env.UNIFI_API_TOKEN;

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
  logger.debug({ method, url }, "UniFi API request");

  const res = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-API-KEY": UNIFI_API_TOKEN,
    },
    body: body ? JSON.stringify(body) : undefined,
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

export interface UnifiHost {
  id: string;
  hardwareId: string;
  type: string;
  ipAddress: string;
  isBlocked: boolean;
  reportedState: { hostname?: string; version?: string };
}

// ─── Host discovery (cloud API) ───────────────────────────────────────────────

let _cachedHostId: string | null = null;

export async function getHostId(): Promise<string> {
  if (_cachedHostId) return _cachedHostId;
  const result = await unifiRequest<{ data: UnifiHost[] }>("GET", "/v1/hosts");
  const hosts = result.data ?? [];
  if (hosts.length === 0) throw new Error("No UniFi hosts found on this account");
  // Prefer the first host; in multi-site setups the user can extend this
  _cachedHostId = hosts[0].id;
  logger.info({ hostId: _cachedHostId }, "Resolved UniFi host");
  return _cachedHostId;
}

// ─── Users ───────────────────────────────────────────────────────────────────

export async function createUnifiUser(payload: UnifiUserPayload): Promise<UnifiUser> {
  const hostId = await getHostId();
  const result = await unifiRequest<{ data: UnifiUser }>(
    "POST",
    `/v1/access/sites/${hostId}/users`,
    payload
  );
  return result.data;
}

export async function updateUnifiUser(unifiUserId: string, payload: Partial<UnifiUserPayload>): Promise<UnifiUser> {
  const hostId = await getHostId();
  const result = await unifiRequest<{ data: UnifiUser }>(
    "PUT",
    `/v1/access/sites/${hostId}/users/${unifiUserId}`,
    payload
  );
  return result.data;
}

export async function deleteUnifiUser(unifiUserId: string): Promise<void> {
  const hostId = await getHostId();
  await unifiRequest<void>("DELETE", `/v1/access/sites/${hostId}/users/${unifiUserId}`);
}

// ─── Access Policies ─────────────────────────────────────────────────────────

export async function fetchUnifiPolicies(): Promise<UnifiPolicy[]> {
  const hostId = await getHostId();
  // First try the cloud Access path, fall back to direct developer path
  try {
    const result = await unifiRequest<{ data: UnifiPolicy[] }>(
      "GET",
      `/v1/access/sites/${hostId}/policies`
    );
    return result.data ?? [];
  } catch {
    const result = await unifiRequest<{ data: UnifiPolicy[] }>(
      "GET",
      "/api/v1/developer/access-policies"
    );
    return result.data ?? [];
  }
}

export async function assignPolicyToUnifiUser(unifiUserId: string, policyId: string): Promise<void> {
  const hostId = await getHostId();
  await unifiRequest<void>(
    "PUT",
    `/v1/access/sites/${hostId}/users/${unifiUserId}/access-policies`,
    { access_policy_ids: [policyId] }
  );
}

// ─── Credentials ─────────────────────────────────────────────────────────────

export async function assignPinToUnifiUser(unifiUserId: string, pin: string): Promise<void> {
  const hostId = await getHostId();
  await unifiRequest<void>(
    "PUT",
    `/v1/access/sites/${hostId}/users/${unifiUserId}/credentials/pin-code`,
    { pin_code: pin }
  );
}

export async function assignNfcToUnifiUser(unifiUserId: string, token: string): Promise<void> {
  const hostId = await getHostId();
  await unifiRequest<void>(
    "POST",
    `/v1/access/sites/${hostId}/users/${unifiUserId}/credentials/nfc-cards`,
    { token }
  );
}

// ─── License Plates ──────────────────────────────────────────────────────────

export async function assignLicensePlatesToUnifiUser(unifiUserId: string, plates: string[]): Promise<void> {
  const hostId = await getHostId();
  await unifiRequest<void>(
    "PUT",
    `/v1/access/sites/${hostId}/users/${unifiUserId}/credentials/license-plates`,
    { license_plate_numbers: plates }
  );
}

// ─── Sync helper ─────────────────────────────────────────────────────────────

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
