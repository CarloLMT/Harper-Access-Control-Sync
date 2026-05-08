import { logger } from "./logger";
import https from "node:https";

const UNIFI_HOST = process.env.UNIFI_HOST;
const UNIFI_API_TOKEN = process.env.UNIFI_API_TOKEN;

function getBaseUrl(): string {
  if (!UNIFI_HOST) throw new Error("UNIFI_HOST is not configured");
  const host = UNIFI_HOST.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return `https://${host}`;
}

// Reusable HTTPS agent that skips TLS verification for the self-signed cert on the local controller
const tlsAgent = new https.Agent({ rejectUnauthorized: false });

async function unifiRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!UNIFI_API_TOKEN) throw new Error("UNIFI_API_TOKEN is not configured");

  const urlStr = `${getBaseUrl()}${path}`;
  const bodyStr = body ? JSON.stringify(body) : undefined;

  logger.debug({ method, url: urlStr }, "UniFi API request");

  const parsed = new URL(urlStr);

  return new Promise<T>((resolve, reject) => {
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port ? parseInt(parsed.port, 10) : 443,
        path: parsed.pathname + parsed.search,
        method,
        agent: tlsAgent,
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${UNIFI_API_TOKEN}`,
          "bypass-tunnel-reminder": "true",
          ...(bodyStr ? { "Content-Length": Buffer.byteLength(bodyStr).toString() } : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => { data += chunk.toString(); });
        res.on("end", () => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            reject(new Error(`UniFi API ${method} ${path} → ${status}: ${data}`));
            return;
          }
          if (status === 204) {
            resolve(undefined as T);
            return;
          }
          try {
            resolve(JSON.parse(data) as T);
          } catch {
            reject(new Error(`UniFi API ${method} ${path} → non-JSON response: ${data}`));
          }
        });
      }
    );
    req.on("error", (err: Error) => reject(new Error(`UniFi API ${method} ${path} → network error: ${err.message}`)));
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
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

// UDM Pro running UniFi OS routes the Access API through this proxy prefix
const ACCESS_API = "/proxy/access/api/v1";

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
