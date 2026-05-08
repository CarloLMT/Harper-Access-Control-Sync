import { logger } from "./logger";
import https from "node:https";

const UNIFI_HOST     = process.env.UNIFI_HOST;
const UNIFI_API_TOKEN = process.env.UNIFI_API_TOKEN;
const UNIFI_USERNAME = process.env.UNIFI_USERNAME;
const UNIFI_PASSWORD = process.env.UNIFI_PASSWORD;

// Try these in order to find what this firmware version supports
// "no-man zone" 404 = path not found; 401 = path found, wrong key
const ACCESS_API = "/api/v1/developer";

function getHostname(): string {
  if (!UNIFI_HOST) throw new Error("UNIFI_HOST is not configured");
  return UNIFI_HOST.replace(/^https?:\/\//, "").replace(/\/$/, "").split(":")[0];
}

function getPort(): number {
  if (!UNIFI_HOST) return 443;
  const stripped = UNIFI_HOST.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const parts = stripped.split(":");
  return parts.length > 1 ? parseInt(parts[1], 10) : 443;
}

// Reusable HTTPS agent — skips TLS verification for self-signed certs
const tlsAgent = new https.Agent({ rejectUnauthorized: false });

// ─── Session cache ────────────────────────────────────────────────────────────

let _sessionCookie: string | null = null;
let _sessionExpiry  = 0;

function rawRequest(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
  const hostname = getHostname();
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname,
        port: getPort(),
        path,
        method,
        agent: tlsAgent,
        headers: {
          "Content-Type": "application/json",
          "bypass-tunnel-reminder": "true",
          ...headers,
          ...(body ? { "Content-Length": Buffer.byteLength(body).toString() } : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => { data += chunk.toString(); });
        res.on("end", () => resolve({
          status: res.statusCode ?? 0,
          headers: res.headers as Record<string, string | string[]>,
          body: data,
        }));
      }
    );
    req.on("error", (err: Error) => reject(err));
    if (body) req.write(body);
    req.end();
  });
}

async function getSessionCookie(): Promise<string> {
  if (_sessionCookie && Date.now() < _sessionExpiry) return _sessionCookie;

  if (!UNIFI_USERNAME || !UNIFI_PASSWORD) {
    throw new Error("UNIFI_USERNAME and UNIFI_PASSWORD are required for UniFi OS login");
  }

  logger.info("Logging in to UniFi Access...");

  // Port 12445 (standalone UniFi Access) uses /api/v1/login and returns a Bearer token
  const res = await rawRequest(
    "POST",
    "/api/v1/login",
    {},
    JSON.stringify({ username: UNIFI_USERNAME, password: UNIFI_PASSWORD }),
  );
  logger.info({ status: res.status, body: res.body.slice(0, 300) }, "UniFi Access login response");

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`UniFi Access login failed (${res.status}): ${res.body}`);
  }

  // Try to get token from JSON body first, then fall back to cookie
  let token: string | null = null;
  try {
    const json = JSON.parse(res.body);
    token = json?.data?.token ?? json?.token ?? json?.data?.authorization ?? null;
  } catch { /* ignore */ }

  if (!token) {
    const setCookies = (res.headers["set-cookie"] as string[] | undefined) ?? [];
    const tokenEntry = setCookies.find((c) => c.startsWith("TOKEN="));
    if (tokenEntry) token = tokenEntry.split(";")[0].replace("TOKEN=", "");
  }

  if (!token) throw new Error(`UniFi login succeeded but no token found. Body: ${res.body.slice(0, 200)}`);

  _sessionCookie = token;
  _sessionExpiry = Date.now() + 8 * 60 * 60 * 1000;
  logger.info("UniFi Access session established");
  return _sessionCookie;
}

function clearSession() {
  _sessionCookie = null;
  _sessionExpiry  = 0;
}

// ─── Authenticated request ────────────────────────────────────────────────────

async function unifiRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!UNIFI_API_TOKEN) throw new Error("UNIFI_API_TOKEN is not configured");
  const bodyStr = body ? JSON.stringify(body) : undefined;

  logger.debug({ method, path }, "UniFi API request");

  const res = await rawRequest(method, path, { "Authorization": `Bearer ${UNIFI_API_TOKEN}` }, bodyStr);
  logger.info({ method, path, status: res.status, body: res.body.slice(0, 300) }, "UniFi API response");

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`UniFi API ${method} ${path} → ${res.status}: ${res.body}`);
  }
  if (res.status === 204) return undefined as T;
  try { return JSON.parse(res.body) as T; }
  catch { throw new Error(`UniFi API ${method} ${path} → non-JSON: ${res.body}`); }
}

// ─── Public helpers ───────────────────────────────────────────────────────────

export function isUnifiConfigured(): boolean {
  return !!(UNIFI_HOST && UNIFI_API_TOKEN);
}

export async function unifiProbe(paths: string[]): Promise<Array<{ path: string; status: number; body: string; headers: Record<string, string | string[]> }>> {
  const token = UNIFI_API_TOKEN ?? "(not set)";
  const results = [];
  for (const path of paths) {
    try {
      const res = await rawRequest("GET", path, { "Authorization": `Bearer ${token}` });
      results.push({ path, status: res.status, body: res.body.slice(0, 500), headers: res.headers });
    } catch (err) {
      results.push({ path, status: -1, body: err instanceof Error ? err.message : String(err), headers: {} });
    }
  }
  return results;
}

// ─── Types ────────────────────────────────────────────────────────────────────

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
  const result = await unifiRequest<{ data: UnifiUser }>("POST", `${ACCESS_API}/users`, payload);
  return result.data;
}

export async function updateUnifiUser(unifiUserId: string, payload: Partial<UnifiUserPayload>): Promise<UnifiUser> {
  const result = await unifiRequest<{ data: UnifiUser }>("PUT", `${ACCESS_API}/users/${unifiUserId}`, payload);
  return result.data;
}

export async function deleteUnifiUser(unifiUserId: string): Promise<void> {
  await unifiRequest<void>("DELETE", `${ACCESS_API}/users/${unifiUserId}`);
}

// ─── Access Policies ─────────────────────────────────────────────────────────

export async function fetchUnifiPolicies(): Promise<UnifiPolicy[]> {
  const result = await unifiRequest<{ data: UnifiPolicy[] }>("GET", `${ACCESS_API}/access_policies`);
  return result.data ?? [];
}

export async function assignPolicyToUnifiUser(unifiUserId: string, policyId: string): Promise<void> {
  await unifiRequest<void>(
    "PUT",
    `${ACCESS_API}/users/${unifiUserId}/access_policies`,
    { access_policy_ids: [policyId] }
  );
}

// ─── Credentials ─────────────────────────────────────────────────────────────

export async function assignPinToUnifiUser(unifiUserId: string, pin: string): Promise<void> {
  await unifiRequest<void>(
    "POST",
    `${ACCESS_API}/users/${unifiUserId}/credentials`,
    { type: "PIN", pin_code: pin }
  );
}

export async function assignNfcToUnifiUser(unifiUserId: string, token: string): Promise<void> {
  await unifiRequest<void>(
    "POST",
    `${ACCESS_API}/cards`,
    { user_id: unifiUserId, token }
  );
}

// ─── License Plates ──────────────────────────────────────────────────────────

export async function assignLicensePlatesToUnifiUser(unifiUserId: string, plates: string[]): Promise<void> {
  await unifiRequest<void>(
    "PUT",
    `${ACCESS_API}/users/${unifiUserId}/license_plates`,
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
