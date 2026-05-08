import { logger } from "./logger";
import https from "node:https";

const UNIFI_HOST     = process.env.UNIFI_HOST;
const UNIFI_USERNAME = process.env.UNIFI_USERNAME;
const UNIFI_PASSWORD = process.env.UNIFI_PASSWORD;

// UDM Pro with UniFi OS routes Access API through this prefix (port 443)
const ACCESS_API = "/proxy/access/api/v1";

function getHostname(): string {
  if (!UNIFI_HOST) throw new Error("UNIFI_HOST is not configured");
  return UNIFI_HOST.replace(/^https?:\/\//, "").replace(/\/$/, "");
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
        port: 443,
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

  logger.info("Logging in to UniFi OS...");
  // Try multiple known UniFi login paths across firmware versions
  const loginPaths = [
    "/api/auth/login",           // UniFi OS 3.x (UDM Pro)
    "/api/login",                // UniFi OS 2.x
    "/v2/api/auth/login",        // UniFi Access standalone
    "/api/v1/developer/auth/login", // Access API developer login
  ];

  let res = { status: 0, headers: {} as Record<string, string | string[]>, body: "" };
  for (const loginPath of loginPaths) {
    res = await rawRequest(
      "POST",
      loginPath,
      {},
      JSON.stringify({ username: UNIFI_USERNAME, password: UNIFI_PASSWORD }),
    );
    logger.info({ loginPath, status: res.status, body: res.body.slice(0, 200) }, "UniFi login attempt");
    if (res.status !== 404) break;
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`UniFi OS login failed (${res.status}): ${res.body}`);
  }

  const setCookies = (res.headers["set-cookie"] as string[] | undefined) ?? [];
  const tokenEntry = setCookies.find((c) => c.startsWith("TOKEN="));
  if (!tokenEntry) throw new Error("UniFi OS login did not return a TOKEN cookie");

  _sessionCookie = tokenEntry.split(";")[0]; // e.g. "TOKEN=eyJ..."
  _sessionExpiry = Date.now() + 8 * 60 * 60 * 1000; // cache for 8 hours
  logger.info("UniFi OS session established");
  return _sessionCookie;
}

function clearSession() {
  _sessionCookie = null;
  _sessionExpiry  = 0;
}

// ─── Authenticated request ────────────────────────────────────────────────────

async function unifiRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const cookie  = await getSessionCookie();
  const bodyStr = body ? JSON.stringify(body) : undefined;

  logger.debug({ method, path }, "UniFi API request");

  const res = await rawRequest(method, path, { Cookie: cookie }, bodyStr);

  if (res.status === 401) {
    // Session expired — clear cache and retry once
    clearSession();
    const cookie2 = await getSessionCookie();
    const res2 = await rawRequest(method, path, { Cookie: cookie2 }, bodyStr);
    if (res2.status < 200 || res2.status >= 300) {
      throw new Error(`UniFi API ${method} ${path} → ${res2.status}: ${res2.body}`);
    }
    if (res2.status === 204) return undefined as T;
    try { return JSON.parse(res2.body) as T; }
    catch { throw new Error(`UniFi API ${method} ${path} → non-JSON: ${res2.body}`); }
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`UniFi API ${method} ${path} → ${res.status}: ${res.body}`);
  }
  if (res.status === 204) return undefined as T;
  try { return JSON.parse(res.body) as T; }
  catch { throw new Error(`UniFi API ${method} ${path} → non-JSON: ${res.body}`); }
}

// ─── Public helpers ───────────────────────────────────────────────────────────

export function isUnifiConfigured(): boolean {
  return !!(UNIFI_HOST && UNIFI_USERNAME && UNIFI_PASSWORD);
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
