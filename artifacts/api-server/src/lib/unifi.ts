import { logger } from "./logger";
import https from "node:https";
import { syncVerifiedLicensePlates } from "./unifi-license-plates";
import { confirmsExpectedNfcToken, confirmsExpectedPinToken } from "./unifi-credential-guards";
import { isUnifiAccountConflict, UnifiAccountConflictError } from "./unifi-account-conflict";

const UNIFI_HOST      = process.env.UNIFI_HOST;
const UNIFI_API_TOKEN = process.env.UNIFI_API_TOKEN;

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

// The UniFi controller presents a self-signed certificate that Node.js would
// reject by default. This agent scopes the bypass to UniFi API calls only —
// it does NOT set NODE_TLS_REJECT_UNAUTHORIZED globally.
//
// keepAlive reuses the TLS connection between calls. Without it every API call
// paid a full TCP + TLS handshake through the bridge tunnel (a sync makes
// 10-14 calls per resident per gate). maxSockets stays small so a single NVR
// is never hit with more than a few simultaneous requests.
const tlsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  keepAliveMsecs: 10_000,
  maxSockets: 4,
  maxFreeSockets: 4,
});

/** Read a non-negative integer tuning knob from the environment. */
function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

// ─── Short-lived per-site read caches ────────────────────────────────────────
// The access-policy list and user-group list are identical for every resident
// of a run, but were re-fetched for every resident. Caching them for a short
// window removes two calls per resident per gate. Per-user assignment is still
// verified by a fresh read, so a stale list can only cause a visible failure.

const SITE_LIST_CACHE_TTL_MS = envInt("UNIFI_SITE_LIST_CACHE_TTL_MS", 60_000);
const siteListCache = new Map<string, { value: unknown; fetchedAt: number }>();

async function cachedSiteList<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = siteListCache.get(key);
  if (hit && Date.now() - hit.fetchedAt < SITE_LIST_CACHE_TTL_MS) return hit.value as T;
  const value = await load();
  siteListCache.set(key, { value, fetchedAt: Date.now() });
  return value;
}

/** Drop cached policy/group lists for a site (call after creating a policy). */
export function invalidateSiteListCache(siteSlug: string): void {
  for (const key of siteListCache.keys()) {
    if (key.startsWith(`${siteSlug}:`)) siteListCache.delete(key);
  }
}

// ─── Per-site user list cache ─────────────────────────────────────────────────
// When CODE_ADMIN_EMAIL_EXIST is returned during a bulk sync, every conflicting
// resident would otherwise paginate through thousands of users independently.
// This cache fetches the full user list ONCE per site and reuses it for all
// conflict lookups within the same sync window (TTL = 10 minutes).

const USER_CACHE_TTL_MS = 10 * 60 * 1000;
const userListCache = new Map<string, { users: UnifiUser[]; fetchedAt: number }>();

// Smaller pages prevent NVR controllers (which are slower than UDM Pros) from
// returning 504 "Controller timed out" on large user-list requests.
const USER_LIST_PAGE_SIZE = 100;
const USER_LIST_MAX_RETRIES = 2;
const USER_LIST_RETRY_DELAY_MS = 5_000;
export const STRICT_USER_LIST_PAGE_SIZE = 100;
const STRICT_USER_LIST_MAX_PAGES = 10_000;
const STRICT_USER_LIST_RETRY_DELAYS_MS = [2_000, 4_000] as const;

type StrictInventoryDelay = (milliseconds: number) => void | Promise<void>;

function isStrictInventoryTimeout(error: unknown): boolean {
  if (error && typeof error === "object") {
    const candidate = error as { name?: unknown; status?: unknown; statusCode?: unknown };
    if (candidate.name === "AbortError" || candidate.status === 504 || candidate.statusCode === 504) return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /\b504\b|controller timed out|\btimeout\b|\btimed out\b/i.test(message);
}

async function fetchStrictInventoryPage(
  fetchPage: (page: number, pageSize: number) => Promise<unknown>,
  page: number,
  delay: StrictInventoryDelay,
  pageSize: number,
  retryDelays: readonly number[],
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchPage(page, pageSize);
    } catch (error) {
      if (!isStrictInventoryTimeout(error) || attempt === retryDelays.length) throw error;
      await delay(retryDelays[attempt]);
    }
  }
}

/**
 * Read every inventory page or fail closed. This is deliberately separate from
 * the sync conflict cache: a partial inventory is useful for recovery hints,
 * but is unsafe evidence that a resident is absent from the live console.
 */
export async function fetchStrictUserInventory(
  fetchPage: (page: number, pageSize: number) => Promise<unknown>,
  onPage?: (inventoryCount: number, page: number) => void | Promise<void>,
  delay: StrictInventoryDelay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  options: { pageSize?: number; retryDelaysMs?: readonly number[]; interPageDelayMs?: number } = {},
): Promise<UnifiUser[]> {
  const pageSize = options.pageSize ?? STRICT_USER_LIST_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > STRICT_USER_LIST_PAGE_SIZE) {
    throw new Error("Invalid strict inventory page size");
  }
  const all: UnifiUser[] = [];
  const seenUserIds = new Set<string>();
  let expectedTotal: number | null = null;
  for (let page = 1; page <= STRICT_USER_LIST_MAX_PAGES; page++) {
    const raw = await fetchStrictInventoryPage(fetchPage, page, delay, pageSize,
      options.retryDelaysMs ?? STRICT_USER_LIST_RETRY_DELAYS_MS);
    assertUnifiSuccess(raw, `user inventory page ${page}`);
    if (!raw || typeof raw !== "object" || !Array.isArray((raw as { data?: unknown }).data)) {
      throw new Error(`Malformed UniFi user inventory page ${page}`);
    }
    const users = (raw as { data: unknown[] }).data;
    for (const user of users) {
      if (!user || typeof user !== "object" || typeof (user as { id?: unknown }).id !== "string" ||
          !(user as { id: string }).id.trim()) {
        throw new Error(`Malformed UniFi user record on inventory page ${page}`);
      }
      const id = (user as { id: string }).id;
      if (seenUserIds.has(id)) {
        throw new Error(`Repeated UniFi user ${id} on inventory page ${page}; inventory is incomplete`);
      }
      seenUserIds.add(id);
      all.push(user as UnifiUser);
    }
    await onPage?.(all.length, page);
    const total = inventoryTotal(raw);
    if (total !== null) {
      if (expectedTotal !== null && total !== expectedTotal) {
        throw new Error("UniFi user inventory total changed during pagination; inventory is incomplete");
      }
      expectedTotal = total;
    }
    if (expectedTotal !== null && (all.length > expectedTotal || (users.length < pageSize && all.length < expectedTotal))) {
      throw new Error(`Truncated UniFi user inventory page ${page}; controller reports ${expectedTotal} total users`);
    }
    if ((expectedTotal !== null && all.length === expectedTotal) || users.length < pageSize) return all;
    if (options.interPageDelayMs) await delay(options.interPageDelayMs);
  }
  throw new Error(`UniFi user inventory exceeded ${STRICT_USER_LIST_MAX_PAGES} pages`);
}

function strictPolicies(result: unknown, label: string): UnifiPolicy[] {
  assertUnifiSuccess(result, label);
  if (!result || typeof result !== "object" || !Array.isArray((result as { data?: unknown }).data)) {
    throw new Error(`Malformed UniFi ${label}`);
  }
  const policies = (result as { data: unknown[] }).data;
  const ids = new Set<string>();
  return policies.map((policy) => {
    if (!policy || typeof policy !== "object" || typeof (policy as { id?: unknown }).id !== "string" ||
        typeof (policy as { name?: unknown }).name !== "string" || !(policy as { id: string }).id ||
        !(policy as { name: string }).name.trim()) {
      throw new Error(`Malformed UniFi ${label} record`);
    }
    const typed = policy as UnifiPolicy;
    if (ids.has(typed.id)) throw new Error(`Repeated UniFi policy ${typed.id} in ${label}`);
    ids.add(typed.id);
    return typed;
  });
}

function assertUnifiSuccess(result: unknown, label: string): void {
  const code = result && typeof result === "object" ? (result as { code?: unknown }).code : undefined;
  if (typeof code === "string" && code !== "SUCCESS") {
    throw new Error(`UniFi ${label} returned non-success code ${code}`);
  }
}

function inventoryTotal(result: unknown): number | null {
  if (!result || typeof result !== "object") return null;
  const object = result as {
    total?: unknown; total_count?: unknown; pagination?: { total?: unknown }; meta?: { total?: unknown };
  };
  const value = object.total ?? object.total_count ?? object.pagination?.total ?? object.meta?.total;
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error("Malformed UniFi user inventory total");
  }
  return value;
}

async function fetchAllUsersForSite(
  siteSlug: string,
  reqFn: <T>(method: string, path: string, body?: unknown) => Promise<T>,
  accessApi: string,
): Promise<UnifiUser[]> {
  const cached = userListCache.get(siteSlug);
  if (cached && Date.now() - cached.fetchedAt < USER_CACHE_TTL_MS) {
    return cached.users;
  }
  const all: UnifiUser[] = [];
  let page = 1;
  while (true) {
    let result: { data: UnifiUser[] } | undefined;
    let lastErr: Error | undefined;

    // Retry each page independently — NVR controllers can 504 on first attempt
    // but succeed on a retry once the controller has settled.
    for (let attempt = 0; attempt <= USER_LIST_MAX_RETRIES; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, USER_LIST_RETRY_DELAY_MS));
      }
      try {
        result = await reqFn<{ data: UnifiUser[] }>(
          "GET",
          `${accessApi}/users?page_size=${USER_LIST_PAGE_SIZE}&page_num=${page}`,
        );
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        logger.warn(
          { siteSlug, page, attempt, err: lastErr.message },
          "fetchAllUsersForSite: page fetch failed — will retry",
        );
      }
    }

    if (!result) {
      // Legacy read-only callers may receive partial results. Allocation must
      // use listUsersStrict, never these results, to authorize creation.
      logger.error(
        { siteSlug, page, collected: all.length, err: lastErr?.message },
        "fetchAllUsersForSite: giving up after retries; returning partial list",
      );
      break;
    }

    const users = result.data ?? [];
    all.push(...users);
    if (users.length < USER_LIST_PAGE_SIZE) break;
    page++;
  }
  userListCache.set(siteSlug, { users: all, fetchedAt: Date.now() });
  return all;
}

/** Invalidate the user list cache for a site (call after creating a new user). */
export function invalidateUserCache(siteSlug: string): void {
  userListCache.delete(siteSlug);
}

// ─── Raw HTTP request to bridge ───────────────────────────────────────────────

const REQUEST_TIMEOUT_MS = 30_000;

function rawRequest(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
  bridgeHost?: string,
): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
  const hostname = bridgeHost ? bridgeHost.replace(/^https?:\/\//, "").replace(/\/$/, "") : getHostname();
  const port = bridgeHost ? 443 : getPort();
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname,
        port,
        path,
        method,
        agent: tlsAgent,
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          "Content-Type": "application/json",
          "ngrok-skip-browser-warning": "true",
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
    req.on("timeout", () => {
      req.destroy(new Error(`UniFi request timed out after ${REQUEST_TIMEOUT_MS}ms: ${method} ${path}`));
    });
    req.on("error", (err: Error) => reject(err));
    if (body) req.write(body);
    req.end();
  });
}

// ─── Per-site authenticated request ──────────────────────────────────────────

export async function siteRequest<T>(
  siteSlug: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
  bridgeHost?: string,
): Promise<T> {
  const bodyStr = body ? JSON.stringify(body) : undefined;
  logger.debug({ siteSlug, method, path }, "UniFi site request");

  const extraHeaders: Record<string, string> = siteSlug !== "default"
    ? { "X-Site-Id": siteSlug }
    : {};
  const res = await rawRequest(method, path, {
    "X-API-KEY": token,
    "Authorization": `Bearer ${token}`,
    ...extraHeaders,
  }, bodyStr, bridgeHost);

  // User read-back includes credentials and contact data. Log protocol status,
  // not response bodies, while retaining controller codes for diagnosis.
  let responseCode: unknown;
  try { responseCode = JSON.parse(res.body)?.code; } catch { /* Non-JSON handled below. */ }
  logger.info({
    siteSlug, method, path, status: res.status,
    code: typeof responseCode === "string" ? responseCode : undefined,
  }, "UniFi site response");

  if (res.status < 200 || res.status >= 300) {
    if (method === "POST" && path === `${ACCESS_API}/users` && isUnifiAccountConflict(responseCode)) {
      throw new UnifiAccountConflictError();
    }
    throw new Error(`UniFi [${siteSlug}] ${method} ${path} → ${res.status}: ${res.body}`);
  }
  if (res.status === 204) return undefined as T;
  try { return JSON.parse(res.body) as T; }
  catch { throw new Error(`UniFi [${siteSlug}] ${method} ${path} → non-JSON: ${res.body}`); }
}

// ─── Legacy single-site request (uses env UNIFI_API_TOKEN) ───────────────────

async function unifiRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!UNIFI_API_TOKEN) throw new Error("UNIFI_API_TOKEN is not configured");
  return siteRequest<T>("default", UNIFI_API_TOKEN, method, path, body);
}

// ─── Public helpers ───────────────────────────────────────────────────────────

export function isUnifiConfigured(): boolean {
  return !!(UNIFI_HOST && UNIFI_API_TOKEN);
}

export async function unifiProbe(
  paths: string[],
  siteSlug = "default",
  token?: string,
): Promise<Array<{ path: string; status: number; body: string; headers: Record<string, string | string[]> }>> {
  const useToken = token ?? UNIFI_API_TOKEN ?? "(not set)";
  const results = [];
  for (const path of paths) {
    try {
      const res = await rawRequest("GET", path, {
        "Authorization": `Bearer ${useToken}`,
        "X-Site-Id": siteSlug,
      });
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
  /** SSO/invite email — triggers a Ubiquiti account invite. DO NOT use for residents. */
  email?: string;
  /** Contact email — stored on the profile without triggering any invite. Use this. */
  user_email?: string;
  phone?: string;
  employee_number?: string;
  user_type?: string;
}

/**
 * Build the display name to send as `first_name` in UniFi.
 * These NVR firmware versions surface `first_name` as the sole display name;
 * `last_name` is stored but not shown in most UniFi views. Combining both into
 * `first_name` ensures the full name always appears — "Unknown" is filtered out
 * since it is only a ResiSync placeholder for residents imported without a surname.
 */
export function buildUnifiDisplayName(firstName: string, lastName: string): string {
  const parts = [firstName, lastName].filter((n) => n && n.trim() !== "" && n.trim().toLowerCase() !== "unknown");
  return parts.join(" ").trim() || firstName;
}

/** Returns true for emails that are real enough to send to UniFi.
 *  Blocks obvious placeholder domains from seed data (@email.com, @example.com, @test.com). */
export function isRealEmail(email: string): boolean {
  if (!email || !email.includes("@")) return false;
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  const blocked = ["email.com", "example.com", "test.com", "example.org", "example.net"];
  return !blocked.includes(domain);
}

export interface UnifiUserGroup {
  id: string;
  name: string;
  system_name?: string;
}

export interface UnifiCredential {
  id?: string;
  token?: string;
  alias?: string;
  pin_code?: string;
  card_number?: string;
  nfc_token?: string;
}

export interface UnifiNfcCard {
  id?: string;
  /** The raw NFC token string */
  token?: string;
  alias?: string;
  type?: string;
}

export interface UnifiPinCode {
  /** Hashed token representation of the PIN */
  token?: string;
  alias?: string;
}

export interface UnifiTouchPassBundle {
  bundle_id: string;
  bundle_status: string;
  device_id?: string;
  device_name?: string;
  device_type?: number;
  source?: string;
}

export interface UnifiTouchPass {
  id: string;
  status: string;
  card_id?: string;
  card_name?: string;
  user_id?: string;
  user_name?: string;
  bundles?: UnifiTouchPassBundle[];
  activated_at?: unknown;
  expired_at?: unknown;
}

export interface UnifiUser {
  id: string;
  first_name: string;
  last_name: string;
  email?: string;
  /** Contact email — stored on profile, no SSO invite sent */
  user_email?: string;
  phone?: string;
  employee_number?: string;
  user_type?: string;
  status?: string;
  username?: string;
  full_name?: string;
  /** NFC cards — actual field name from UniFi Developer API */
  nfc_cards?: UnifiNfcCard[];
  /** PIN credential — actual field from UniFi Developer API */
  pin_code?: UnifiPinCode | null;
  /** Mobile/Touch Pass credential — present when user has mobile access activated */
  touch_pass?: UnifiTouchPass | null;
  /** Groups this user belongs to — only present on some controller versions */
  groups?: UnifiUserGroup[];
  /** Access policies — only present on some controller versions */
  access_policies?: { policy_id?: string; id?: string; name?: string }[];
  [key: string]: unknown;
}

export interface UnifiPolicy {
  id: string;
  name: string;
  description?: string;
}

// UniFi Access timeline event shape (from GET /api/v1/developer/timeline)
export interface UnifiAccessEvent {
  id: string;
  type?: string;
  trigger_time: number; // unix ms
  device_name?: string;
  device_id?: string;
  actor?: {
    id?: string;
    display_name?: string;
    type?: string;
  };
  authentication?: {
    type?: string;
  };
  [key: string]: unknown;
}

// ─── Per-site client factory ──────────────────────────────────────────────────

export interface UnifiSiteClient {
  slug: string;
  listUsers(): Promise<UnifiUser[]>;
  /** Strict full inventory for read-only verification. Never returns a partial list. */
  listUsersStrict(onPage?: (inventoryCount: number, page: number) => void | Promise<void>): Promise<UnifiUser[]>;
  /** `cached` reuses a list read within the last minute (sync runs only). */
  listUserGroups(options?: { cached?: boolean }): Promise<UnifiUserGroup[]>;
  getGroupMembers(groupId: string): Promise<UnifiUser[]>;
  getUser(unifiUserId: string): Promise<UnifiUser>;
  /** Gate-side name/email search (fast; does not match license plates). */
  searchUsers(keyword: string): Promise<UnifiUser[]>;
  getUserStrict(unifiUserId: string): Promise<UnifiUser>;
  getUserAccessPolicies(unifiUserId: string): Promise<UnifiPolicy[]>;
  getUserAccessPoliciesStrict(unifiUserId: string): Promise<UnifiPolicy[]>;
  createUser(payload: UnifiUserPayload): Promise<UnifiUser>;
  updateUser(unifiUserId: string, payload: Partial<UnifiUserPayload>): Promise<UnifiUser>;
  deleteUser(unifiUserId: string): Promise<void>;
  fetchPolicies(): Promise<UnifiPolicy[]>;
  /** Fresh read by default; `cached` reuses a validated list read within the last minute (sync runs only). */
  fetchPoliciesStrict(options?: { cached?: boolean }): Promise<UnifiPolicy[]>;
  createPolicy(name: string, description?: string): Promise<UnifiPolicy>;
  fetchAccessEvents(sinceMs: number | undefined, pageNum: number, pageSize: number): Promise<UnifiAccessEvent[]>;
  assignPoliciesToUser(unifiUserId: string, policyIds: string[]): Promise<void>;
  /**
   * NOTE: Group assignment via the Developer API is not supported on this NVR firmware.
   * Every approach (user_group_ids in PUT/POST, POST /user_groups/{id}/users, PUT /user_groups/{id})
   * returns SUCCESS but has no effect. Groups must be assigned manually in the UniFi console.
   * This method is retained for future firmware compatibility but currently does nothing useful.
   */
  assignUserToGroup(groupId: string, unifiUserId: string): Promise<void>;
  assignPinToUser(unifiUserId: string, pin: string): Promise<void>;
  assignNfcToUser(unifiUserId: string, nfcToken: string): Promise<void>;
  assignLicensePlates(unifiUserId: string, plates: string[]): Promise<void>;
  /**
   * Sends a UniFi endpoint (mobile app) invite to a user.
   * Gracefully skips if the firmware does not support the invitations endpoint.
   */
  sendEndpointInvite(unifiUserId: string, email: string): Promise<void>;
  syncResident(resident: {
    unifiUserId?: string | null;
    omitEmail?: boolean;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    role: string;
  }): Promise<string>;
  probe(): Promise<{ connected: boolean; message: string }>;
}

// Minimum gap between consecutive API calls to the same site client.
// Without this, a single resident sync fires 7-10 requests back-to-back
// and overwhelms the UniFi console even when residents themselves are
// processed one at a time.
// Tunable without a redeploy: set UNIFI_INTER_CALL_DELAY_MS in Replit Secrets
// (0 disables it; 500 restores the previous behaviour).
const INTER_CALL_DELAY_MS = envInt("UNIFI_INTER_CALL_DELAY_MS", 150);

// Transient network error patterns that are safe to retry.
// HTTP-level errors (4xx/5xx) are intentional responses and must NOT be retried.
const TRANSIENT_ERROR_PATTERNS = [
  "socket hang up",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "timed out after",
  "network timeout",
];

function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return TRANSIENT_ERROR_PATTERNS.some((p) => msg.toLowerCase().includes(p.toLowerCase()));
}

/**
 * A bridge answers 502/503/504 when the controller is slow or busy. For a GET
 * that is always safe to repeat, so give reads one more chance after a pause.
 * Writes are never retried here: a timed-out write may have been applied, and
 * only a read-back can tell.
 */
export function isRetryableGatewayRead(method: string, err: unknown): boolean {
  if (method !== "GET") return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /→ (502|503|504):/.test(msg);
}
const GATEWAY_READ_RETRY_DELAY_MS = envInt("UNIFI_GATEWAY_RETRY_DELAY_MS", 4_000);

/**
 * Per-gate override of the call spacing, e.g. UNIFI_INTER_CALL_DELAY_MS_EAST_GATE_NVR=500
 * for the slug east-gate-nvr. Falls back to UNIFI_INTER_CALL_DELAY_MS.
 */
function interCallDelayFor(siteSlug: string): number {
  return envInt(`UNIFI_INTER_CALL_DELAY_MS_${siteSlug.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, INTER_CALL_DELAY_MS);
}

const RETRY_ATTEMPTS = 2;       // up to 2 retries (3 total attempts)
const RETRY_DELAY_BASE_MS = 3_000; // 3s then 6s back-off

export function createSiteClient(siteSlug: string, token: string, bridgeHost?: string, beforeRequest?: () => Promise<void>): UnifiSiteClient {
  const callDelayMs = interCallDelayFor(siteSlug);
  const req = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let lastErr: unknown;
    let gatewayRetried = false;
    for (let attempt = 0; attempt <= RETRY_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        const delay = RETRY_DELAY_BASE_MS * attempt;
        logger.warn(
          { siteSlug, method, path, attempt, delay, err: lastErr instanceof Error ? lastErr.message : String(lastErr) },
          "site-client: transient error — retrying",
        );
        await new Promise((r) => setTimeout(r, delay));
      }
      try {
        await beforeRequest?.();
        const result = await siteRequest<T>(siteSlug, token, method, path, body, bridgeHost);
        if (callDelayMs > 0) await new Promise((r) => setTimeout(r, callDelayMs));
        return result;
      } catch (err) {
        if (!gatewayRetried && isRetryableGatewayRead(method, err)) {
          gatewayRetried = true;
          logger.warn({ siteSlug, method, path, err: err instanceof Error ? err.message : String(err) },
            "site-client: controller busy (gateway error on read) — retrying once");
          await new Promise((r) => setTimeout(r, GATEWAY_READ_RETRY_DELAY_MS));
          attempt--; // does not consume a network-error retry
          continue;
        }
        // User creation has no controller idempotency contract. Even a 502 or
        // timeout may follow a committed POST; only the durable allocator may
        // reconcile it, never this transport retry loop.
        if (!(method === "POST" && path === `${ACCESS_API}/users`) && isTransientError(err) && attempt < RETRY_ATTEMPTS) {
          lastErr = err;
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  };

  return {
    slug: siteSlug,

    async listUsers(): Promise<UnifiUser[]> {
      const result = await req<{ data: UnifiUser[] }>("GET", `${ACCESS_API}/users?page_size=1000`);
      return result.data ?? [];
    },

    async listUsersStrict(onPage?: (inventoryCount: number, page: number) => void | Promise<void>): Promise<UnifiUser[]> {
      // These controllers repeatedly exceed the bridge's 10s deadline at 100
      // users, including late pages. Keep a smaller fixed size for the entire
      // scan: changing size mid-scan would change offsets and skip users.
      const slowGate = siteSlug === "east-gate-nvr" || siteSlug === "west-gate-nvr";
      return fetchStrictUserInventory(
        (page, pageSize) => req<unknown>("GET", `${ACCESS_API}/users?page_size=${pageSize}&page_num=${page}`),
        onPage,
        undefined,
        slowGate ? { pageSize: 25, retryDelaysMs: [5_000, 10_000], interPageDelayMs: 750 } : {},
      );
    },

    async listUserGroups(options?: { cached?: boolean }): Promise<UnifiUserGroup[]> {
      try {
        // Note: UniFi Developer API uses underscores: user_groups (not user-groups)
        const load = async () => {
          const result = await req<{ data: UnifiUserGroup[] }>("GET", `${ACCESS_API}/user_groups?page_size=200`);
          return result.data ?? [];
        };
        return options?.cached ? await cachedSiteList(`${siteSlug}:user_groups`, load) : await load();
      } catch {
        return [];
      }
    },

    async getGroupMembers(groupId: string): Promise<UnifiUser[]> {
      try {
        const result = await req<{ data: UnifiUser[] }>("GET", `${ACCESS_API}/user_groups/${groupId}/users`);
        return result.data ?? [];
      } catch {
        return [];
      }
    },

    async getUser(unifiUserId: string): Promise<UnifiUser> {
      const result = await req<{ data?: UnifiUser; code?: string }>("GET", `${ACCESS_API}/users/${encodeURIComponent(unifiUserId)}`);
      if (result?.code === "CODE_USER_ACCOUNT_NOT_EXIST") throw new Error("CODE_USER_ACCOUNT_NOT_EXIST: Console user is missing");
      if (result?.code !== "SUCCESS" || !result.data || result.data.id !== unifiUserId) {
        throw new Error("IDENTITY_REVIEW_REQUIRED: Console user read was unsuccessful or malformed; account identity cannot be confirmed.");
      }
      return result.data;
    },

    async searchUsers(keyword: string): Promise<UnifiUser[]> {
      const result = await req<{ code?: string; data?: unknown }>("GET", `${ACCESS_API}/users/search?keyword=${encodeURIComponent(keyword)}`);
      if (result?.code !== "SUCCESS") throw new Error(`Gate user search failed (${result?.code ?? "no code"})`);
      const data = result.data as unknown;
      if (Array.isArray(data)) return data as UnifiUser[];
      const list = (data as { users?: unknown; data?: unknown } | null)?.users ?? (data as { data?: unknown } | null)?.data;
      if (Array.isArray(list)) return list as UnifiUser[];
      throw new Error("Gate user search returned an unexpected format");
    },

    async getUserStrict(unifiUserId: string): Promise<UnifiUser> {
      const result = await req<{ code?: string; data?: UnifiUser }>("GET", `${ACCESS_API}/users/${encodeURIComponent(unifiUserId)}`);
      assertUnifiSuccess(result, "plate-only user read");
      if (!result.data || result.data.id !== unifiUserId) throw new Error("Cannot verify license plates: wrong or missing user");
      return result.data;
    },

    async getUserAccessPolicies(unifiUserId: string): Promise<UnifiPolicy[]> {
      const result = await req<{ data: UnifiPolicy[] }>(
        "GET",
        `${ACCESS_API}/users/${unifiUserId}/access_policies`,
      );
      return result.data ?? [];
    },

    async getUserAccessPoliciesStrict(unifiUserId: string): Promise<UnifiPolicy[]> {
      const result = await req<unknown>("GET", `${ACCESS_API}/users/${unifiUserId}/access_policies`);
      return strictPolicies(result, `user ${unifiUserId} policy assignment`);
    },

    async createUser(payload: UnifiUserPayload): Promise<UnifiUser> {
      const result = await req<{ data: UnifiUser; code?: string }>("POST", `${ACCESS_API}/users`, payload);
      if (isUnifiAccountConflict(result?.code)) throw new UnifiAccountConflictError();

      // Never recover a rejected POST by first-name/email search in a partial
      // cache. The journaled allocation layer alone may reconcile strict reads.
      if (result.code !== "SUCCESS" || typeof result.data?.id !== "string" || !result.data.id.trim()) {
        throw new Error("IDENTITY_REVIEW_REQUIRED: Console creation did not return a confirmed user ID; review the creation attempt before retrying.");
      }
      return result.data;
    },

    async updateUser(unifiUserId: string, payload: Partial<UnifiUserPayload>): Promise<UnifiUser> {
      const result = await req<{ data: UnifiUser; code?: string }>("PUT", `${ACCESS_API}/users/${unifiUserId}`, payload);
      const code = (result as { code?: string }).code;
      // Throw recognisable errors so callers can detect and handle specific cases.
      if (code === "CODE_USER_ACCOUNT_NOT_EXIST") {
        throw new Error(`UniFi user ${unifiUserId} not found on site ${siteSlug} (CODE_USER_ACCOUNT_NOT_EXIST)`);
      }
      if (code === "CODE_PARAMS_INVALID") {
        throw new Error(`UniFi user ${unifiUserId} update rejected on site ${siteSlug} (CODE_PARAMS_INVALID)`);
      }
      if (code !== "SUCCESS") throw new Error("Console profile update was not confirmed successful");
      return result.data;
    },

    async deleteUser(unifiUserId: string): Promise<void> {
      const result = await req<{ code?: string; msg?: string }>("DELETE", `${ACCESS_API}/users/${unifiUserId}`);
      // Some firmware returns HTTP 200 with CODE_SYSTEM_ERROR in the body — treat that as a failure
      if (result && (result as { code?: string }).code === "CODE_SYSTEM_ERROR") {
        throw new Error(`UniFi [${siteSlug}] DELETE user ${unifiUserId} → firmware error: ${(result as { msg?: string }).msg ?? "CODE_SYSTEM_ERROR"}`);
      }
    },

    async fetchPolicies(): Promise<UnifiPolicy[]> {
      const result = await req<{ data: UnifiPolicy[] }>("GET", `${ACCESS_API}/access_policies`);
      return result.data ?? [];
    },

    async fetchPoliciesStrict(options?: { cached?: boolean }): Promise<UnifiPolicy[]> {
      // Validation runs inside the loader, so a malformed response is never cached.
      const load = async () => {
        const result = await req<unknown>("GET", `${ACCESS_API}/access_policies`);
        return strictPolicies(result, "access-policy inventory");
      };
      return options?.cached ? cachedSiteList(`${siteSlug}:access_policies`, load) : load();
    },

    async createPolicy(name: string, description?: string): Promise<UnifiPolicy> {
      const result = await req<{ data: UnifiPolicy }>("POST", `${ACCESS_API}/access_policies`, {
        name,
        ...(description ? { description } : {}),
      });
      invalidateSiteListCache(siteSlug);
      return result.data;
    },

    async fetchAccessEvents(sinceMs: number | undefined, pageNum: number, pageSize: number): Promise<UnifiAccessEvent[]> {
      const params = new URLSearchParams({
        page_num: pageNum.toString(),
        page_size: pageSize.toString(),
      });
      if (sinceMs !== undefined) {
        // Use the cursor timestamp inclusive — late-arriving events sharing the
        // boundary ms are re-fetched and deduplicated by the composite unique key.
        params.set("start_time", sinceMs.toString());
      }
      const result = await req<{ data: UnifiAccessEvent[] }>(
        "GET",
        `${ACCESS_API}/timeline?${params.toString()}`,
      );
      return result.data ?? [];
    },

    async assignPoliciesToUser(unifiUserId: string, policyIds: string[]): Promise<void> {
      if (policyIds.length === 0) return;
      const result = await req<{ code?: string }>("PUT", `${ACCESS_API}/users/${unifiUserId}/access_policies`, {
        access_policy_ids: policyIds,
      });
      const code = result.code;
      if (code && code !== "SUCCESS") {
        throw new Error(`Policy assignment rejected by controller: ${code}`);
      }
      logger.info({ siteSlug, unifiUserId, count: policyIds.length }, "Access policies assigned to user");
    },

    async assignUserToGroup(groupId: string, unifiUserId: string): Promise<void> {
      // The NVR firmware requires a raw JSON array as the body — NOT a {user_ids:[...]} object.
      // Every object-wrapped format (user_ids, id, ids, user_id, users, data) returns
      // CODE_PARAMS_INVALID. Confirmed by exhaustive live format testing.
      const result = await req<{ code?: string }>(
        "POST",
        `${ACCESS_API}/user_groups/${groupId}/users`,
        [unifiUserId] as unknown as Record<string, unknown>,
      );

      const code = result.code;
      if (code && code !== "SUCCESS") {
        // Treat any duplicate/already-member response as success — re-syncing a resident
        // who is already in the group should not be an error.
        if (code.includes("DUPLICATE") || code.includes("EXIST") || code.includes("ALREADY")) {
          logger.info({ siteSlug, unifiUserId, groupId }, "User already in group — skipping");
          return;
        }
        throw new Error(`Group assignment rejected by controller: ${code}`);
      }
      logger.info({ siteSlug, unifiUserId, groupId }, "User assigned to group");
    },

    async assignPinToUser(unifiUserId: string, pin: string): Promise<void> {
      // Try nested format first (UniFi Access portal firmware)
      let result = await req<{ code?: string }>("PUT", `${ACCESS_API}/users/${unifiUserId}`, {
        pin_code: { token: pin },
      });
      // Some NVR/UNVR firmware versions reject the nested format — retry flat
      if (result.code === "CODE_PARAMS_INVALID") {
        logger.warn({ siteSlug, unifiUserId }, "assignPinToUser: nested pin_code rejected — retrying with flat format");
        result = await req<{ code?: string }>("PUT", `${ACCESS_API}/users/${unifiUserId}`, {
          pin_code: pin,
        });
      }
      // Throw on any firmware error code so the caller marks this sync incomplete.
      // Previously only CODE_PARAMS_INVALID was checked; other codes (CODE_SYSTEM_ERROR,
      // RESOURCE_NOT_FOUND, etc.) were silently swallowed, making credentials appear
      // synced when they were actually rejected by the controller.
      const pinCode = result.code;
      if (pinCode !== "SUCCESS") {
        if (typeof pinCode === "string" && /DUPLICATE|EXIST|ALREADY/.test(pinCode)) {
          const current = await req("GET", `${ACCESS_API}/users/${encodeURIComponent(unifiUserId)}`);
          if (confirmsExpectedPinToken(current, unifiUserId, pin)) {
            logger.info({ siteSlug, unifiUserId }, "Existing PIN confirmed on this user");
            return;
          }
          throw new Error("UniFi reports this PIN is already in use and could not confirm it belongs to this resident");
        }
        throw new Error(`PIN assignment not confirmed by controller: ${pinCode ?? "missing response code"}`);
      }
      logger.info({ siteSlug, unifiUserId }, "PIN assigned to user");
    },

    async assignNfcToUser(unifiUserId: string, nfcToken: string): Promise<void> {
      let result: { code?: string };
      try {
        // Changed from req<void> to req<{code?:string}> so we can check the firmware
        // response code — a 200 with CODE_SYSTEM_ERROR in the body was previously invisible.
        result = await req<{ code?: string }>("POST", `${ACCESS_API}/cards`, {
          user_id: unifiUserId,
          token: nfcToken,
        });
      } catch (err) {
        // A duplicate/409 may belong to someone else. Read this exact user.
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("DUPLICATE") && !msg.includes("already") && !msg.includes("409")) throw err;
        const current = await req("GET", `${ACCESS_API}/users/${encodeURIComponent(unifiUserId)}`);
        if (confirmsExpectedNfcToken(current, unifiUserId, nfcToken)) {
          logger.info({ siteSlug, unifiUserId }, "Existing NFC card confirmed on this user");
          return;
        }
        throw new Error("NFC assignment was rejected; the expected card could not be confirmed on this user");
      }
      const nfcCode = result.code;
      if (nfcCode !== "SUCCESS") {
        // Duplicate in body (some firmware uses code instead of HTTP 409)
        if (typeof nfcCode === "string" && /DUPLICATE|EXIST|ALREADY/.test(nfcCode)) {
          const current = await req("GET", `${ACCESS_API}/users/${encodeURIComponent(unifiUserId)}`);
          if (confirmsExpectedNfcToken(current, unifiUserId, nfcToken)) {
            logger.info({ siteSlug, unifiUserId }, "Existing NFC card confirmed on this user");
            return;
          }
          throw new Error("NFC assignment was rejected; the expected card could not be confirmed on this user");
        }
        throw new Error(`NFC card assignment not confirmed by controller: ${nfcCode ?? "missing response code"}`);
      }
      logger.info({ siteSlug, unifiUserId }, "NFC card assigned to user");
    },

    async assignLicensePlates(unifiUserId: string, plates: string[]): Promise<void> {
      const userPath = `${ACCESS_API}/users/${encodeURIComponent(unifiUserId)}`;
      await syncVerifiedLicensePlates(unifiUserId, plates, {
        readUser: () => req("GET", userPath),
        // Documented format is a raw array, not license_plate_numbers or a
        // user-profile update (which can ignore unrecognized credential fields).
        assignPlate: (plate) => req("PUT", `${userPath}/license_plates`, [plate]),
      });
      logger.info({ siteSlug, unifiUserId, expectedCount: plates.length }, "Expected license plates verified active on user");
    },

    async sendEndpointInvite(unifiUserId: string, email: string): Promise<void> {
      // Sends a UniFi Access endpoint (mobile app) invite — NOT a Site Manager invite.
      // The user payload deliberately omits email to avoid Site Manager invites; this
      // call passes the email only to the invitations endpoint so the resident gets
      // the Access app invite without gaining any management access.
      // Gracefully skips if this firmware does not support the invitations API.
      try {
        await req<void>("POST", `${ACCESS_API}/users/${unifiUserId}/invitations`, { email });
        logger.info({ siteSlug, unifiUserId }, "Sent UniFi endpoint invite");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // 404 or similar → firmware does not expose the invitations endpoint; skip silently.
        logger.info({ siteSlug, unifiUserId, msg }, "Endpoint invite skipped (not supported on this firmware)");
      }
    },

    async syncResident(resident: {
      unifiUserId?: string | null;
      omitEmail?: boolean;
      firstName: string;
      lastName: string;
      email: string;
      phone: string;
      role: string;
    }): Promise<string> {
      // NOTE: We use `user_email` (contact email) NOT `email` (SSO email).
      // Setting `email` in the payload causes UniFi to send a Ubiquiti account invite
      // to the resident. `user_email` stores the address on the profile silently —
      // staff can see it in the UniFi console and use it when sending endpoint invites
      // manually, without triggering any automatic invite during sync.
      const payload: UnifiUserPayload = {
        first_name: resident.firstName,
        last_name: resident.lastName,
        user_type: "EMPLOYEE",
        // Always clear the SSO `email` field to prevent Ubiquiti invite emails.
        // Use `user_email` for the contact address — stored on profile, no invite sent.
        ...(!resident.omitEmail ? {
          email: "",
          user_email: isRealEmail(resident.email) ? resident.email : "",
        } : {}),
        ...(resident.phone ? { phone: resident.phone } : {}),
      };

      let unifiUserId: string;
      if (resident.unifiUserId) {
        try {
          await this.updateUser(resident.unifiUserId, payload);
          logger.info({ siteSlug, unifiUserId: resident.unifiUserId }, "Updated UniFi user");
          unifiUserId = resident.unifiUserId;
        } catch (updateErr) {
          const msg = updateErr instanceof Error ? updateErr.message : String(updateErr);
          if (msg.includes("CODE_USER_ACCOUNT_NOT_EXIST")) {
            throw new Error("IDENTITY_REVIEW_REQUIRED: Previously linked console account disappeared during update; staff must review the account link. No replacement was created.");
          } else {
            throw updateErr;
          }
        }
      } else {
        const user = await this.createUser(payload);
        logger.info({ siteSlug, unifiUserId: user.id }, "Created UniFi user");
        unifiUserId = user.id;
      }

      return unifiUserId;
    },

    async probe(): Promise<{ connected: boolean; message: string }> {
      try {
        const res = await rawRequest("GET", `${ACCESS_API}/access_policies`, {
          "Authorization": `Bearer ${token}`,
          "X-Site-Id": siteSlug,
        }, undefined, bridgeHost);
        if (res.status >= 200 && res.status < 300) {
          return { connected: true, message: `Connected (${res.status})` };
        }
        return { connected: false, message: `HTTP ${res.status}: ${res.body.slice(0, 120)}` };
      } catch (err) {
        return { connected: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}

// ─── Legacy module-level functions (backward compat, use env UNIFI_API_TOKEN) ─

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

export async function fetchUnifiPolicies(): Promise<UnifiPolicy[]> {
  const result = await unifiRequest<{ data: UnifiPolicy[] }>("GET", `${ACCESS_API}/access_policies`);
  return result.data ?? [];
}

export async function assignPolicyToUnifiUser(unifiUserId: string, policyId: string): Promise<void> {
  await unifiRequest<void>(
    "PUT",
    `${ACCESS_API}/users/${unifiUserId}/access_policies`,
    { access_policy_ids: [policyId] },
  );
}

export async function assignPinToUnifiUser(unifiUserId: string, pin: string): Promise<void> {
  await unifiRequest<void>(
    "PUT",
    `${ACCESS_API}/users/${unifiUserId}`,
    { pin_code: pin },
  );
}

export async function assignNfcToUnifiUser(unifiUserId: string, token: string): Promise<void> {
  await unifiRequest<void>("POST", `${ACCESS_API}/cards`, { user_id: unifiUserId, token });
}

export async function assignLicensePlatesToUnifiUser(unifiUserId: string, plates: string[]): Promise<void> {
  await unifiRequest<void>(
    "PUT",
    `${ACCESS_API}/users/${unifiUserId}/license_plates`,
    { license_plate_numbers: plates },
  );
}

export async function syncResidentToUnifi(resident: {
  unifiUserId?: string | null;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  role: string;
}): Promise<string> {
  // Use user_email (contact) not email (SSO invite) — see syncResident comment above.
  const payload: UnifiUserPayload = {
    first_name: buildUnifiDisplayName(resident.firstName, resident.lastName),
    last_name: resident.lastName,
    email: "",
    ...(isRealEmail(resident.email) ? { user_email: resident.email } : { user_email: "" }),
    ...(resident.phone ? { phone: resident.phone } : {}),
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
