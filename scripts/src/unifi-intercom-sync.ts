#!/usr/bin/env tsx
/**
 * ResiSync — UniFi Intercom Directory Sync
 *
 * Creates/updates one ua_viewer profile per household unit in the UniFi Access
 * intercom directory. Visitors at the UA-Intercom see "Unit 101" instead of
 * scrolling through 4,500 individual resident names.
 *
 * Run from the repo root:
 *   pnpm --filter @workspace/scripts run unifi-intercom-sync -- \
 *     --unifi-url   https://YOUR-TUNNEL.ngrok-free.app \
 *     --unifi-token YOUR_API_TOKEN \
 *     [--site           default] \
 *     [--unit-prefix    "Unit"] \
 *     [--user-type      ua_viewer] \
 *     [--batch-size     10] \
 *     [--delay-ms       300] \
 *     [--batch-pause-ms 2000] \
 *     [--dry-run]
 *
 * Requires: DATABASE_URL env var (set automatically in Replit)
 */

// ── FIELD MAPPING ─────────────────────────────────────────────────────────────
//
//   ResiSync DB field       UniFi intercom field / purpose
//   ─────────────────────   ─────────────────────────────────────────────────
//   resident.unitNumber  →  display name shown on intercom screen, e.g. "Unit 101"
//   resident.email       →  user_email on the viewer profile (primary contact)
//   resident.secEmail    →  attempted via POST /users/:id/invitations (best-effort)
//   resident.firstName   →  combined into residentNames for local logging only
//   resident.lastName    →  combined into residentNames for local logging only
//
//   Stable re-run key:  employee_number = "unit:" + slugify(unitNumber)
//     e.g.  "LOT 405"             →  "unit:lot-405"
//           "101"                 →  "unit:101"
//           "9921 Wild Indigo Cir"→  "unit:9921-wild-indigo-cir"
//   This key lets the script find existing profiles on re-runs without relying
//   on display names, which may change between runs.
//
// ─────────────────────────────────────────────────────────────────────────────

import { and, isNull, isNotNull } from "drizzle-orm";
import { db, pool, residentsTable } from "@workspace/db";

// ── CLI args ──────────────────────────────────────────────────────────────────

const argv = process.argv;

function getArg(name: string, fallback?: string): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return fallback;
  const next = argv[i + 1];
  // `next === undefined` → flag at end of argv (no value given)
  // `next.startsWith("--")` → next token is another flag, not a value
  // We deliberately allow empty-string values so `--unit-prefix ""` works
  if (next === undefined || next.startsWith("--")) return fallback;
  return next;
}

function hasFlag(name: string): boolean {
  return argv.includes(name);
}

const UNIFI_URL    = getArg("--unifi-url")        ?? process.env["UNIFI_URL"]       ?? "";
const UNIFI_TOKEN  = getArg("--unifi-token")       ?? process.env["UNIFI_API_TOKEN"] ?? "";
const SITE_SLUG    = getArg("--site",               "default")!;
const UNIT_PREFIX  = getArg("--unit-prefix",        "Unit")!;
const USER_TYPE    = getArg("--user-type",           "ua_viewer")!;
const BATCH_SIZE   = parseInt(getArg("--batch-size",     "10")!,   10);
const DELAY_MS     = parseInt(getArg("--delay-ms",       "300")!,  10);
const BATCH_PAUSE  = parseInt(getArg("--batch-pause-ms", "2000")!, 10);
const DRY_RUN      = hasFlag("--dry-run");

const ACCESS_API = "/api/v1/developer";

// ── Helpers ───────────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function slugify(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
}

function makeEmployeeNumber(unitNumber: string): string {
  return `unit:${slugify(unitNumber)}`;
}

function makeDisplayName(unitNumber: string): string {
  const trimmed = unitNumber.trim();
  const prefixLower = UNIT_PREFIX.toLowerCase();
  if (
    trimmed.toLowerCase().startsWith(prefixLower + " ") ||
    trimmed.toLowerCase() === prefixLower
  ) {
    return trimmed;
  }
  return `${UNIT_PREFIX} ${trimmed}`.trim();
}

// ── UniFi types ───────────────────────────────────────────────────────────────

interface UnifiUser {
  id: string;
  first_name: string;
  last_name: string;
  employee_number?: string;
  user_email?: string;
  user_type?: string;
}

interface UnifiCreateResponse {
  data?: { id: string };
  code?: string;
  msg?: string;
}

// ── UniFi API ─────────────────────────────────────────────────────────────────
// Requests go through the ngrok/Cloudflare tunnel which has a valid TLS cert —
// no need to disable certificate verification here.

const FETCH_TIMEOUT_MS = 30_000;

async function unifiReq<T>(method: string, path: string, body?: unknown): Promise<T> {
  const url = `${UNIFI_URL}${path}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": UNIFI_TOKEN,
        "Authorization": `Bearer ${UNIFI_TOKEN}`,
        ...(SITE_SLUG !== "default" ? { "X-Site-Id": SITE_SLUG } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (err) {
    const msg = err instanceof Error && err.name === "AbortError"
      ? `timed out after ${FETCH_TIMEOUT_MS}ms`
      : (err instanceof Error ? err.message : String(err));
    throw new Error(`${method} ${path} → ${msg}`);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${method} ${path} → non-JSON response (${res.status}): ${text.slice(0, 200)}`);
  }
}

async function fetchAllUnifiUsers(): Promise<UnifiUser[]> {
  const all: UnifiUser[] = [];
  let page = 1;

  process.stdout.write("    Paginating ");
  while (true) {
    // page_size=100 matches the battle-tested value in unifi.ts — NVR firmware
    // returns 504 "Controller timed out" on larger pages.
    const result = await unifiReq<{ data: UnifiUser[] }>(
      "GET",
      `${ACCESS_API}/users?page_size=100&page_num=${page}`,
    );
    await sleep(DELAY_MS);
    const users = result.data ?? [];
    all.push(...users);
    process.stdout.write(".");
    if (users.length < 100) break;
    page++;
  }
  process.stdout.write("\n");
  return all;
}

// ── Unit grouping ─────────────────────────────────────────────────────────────

interface UnitGroup {
  rawUnit: string;
  displayName: string;
  employeeNumber: string;
  primaryEmail: string | null;
  allEmails: string[];
  residentNames: string[];
  residentCount: number;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  // Box interior is 54 chars wide: 13-char label prefix + 40-char value + " ║"
  const modeLabel = DRY_RUN
    ? "DRY RUN (no changes)".padEnd(40)
    : "LIVE".padEnd(40);

  console.log("\n╔══════════════════════════════════════════════════════╗");
  console.log("║     ResiSync — UniFi Intercom Directory Sync         ║");
  console.log("╠══════════════════════════════════════════════════════╣");
  console.log(`║  Mode       ${modeLabel} ║`);
  if (!DRY_RUN) {
    const urlLabel  = (UNIFI_URL  || "(not set)").slice(0, 40).padEnd(40);
    const siteLabel = SITE_SLUG.slice(0, 40).padEnd(40);
    console.log(`║  UniFi URL  ${urlLabel} ║`);
    console.log(`║  Site       ${siteLabel} ║`);
  }
  console.log(`║  Prefix     ${UNIT_PREFIX.slice(0, 40).padEnd(40)} ║`);
  console.log(`║  User type  ${USER_TYPE.slice(0, 40).padEnd(40)} ║`);
  console.log("╚══════════════════════════════════════════════════════╝\n");

  if (!DRY_RUN) {
    if (!UNIFI_URL) {
      console.error("[ERROR] --unifi-url is required  (e.g. https://xyz.ngrok-free.app)");
      process.exit(1);
    }
    if (!UNIFI_TOKEN) {
      console.error("[ERROR] --unifi-token is required  (or set UNIFI_API_TOKEN env var)");
      process.exit(1);
    }
  }

  // ── 1. Fetch residents from DB ─────────────────────────────────────────────

  console.log("[1/4] Fetching residents from database...");

  const [withUnit, allActive] = await Promise.all([
    db
      .select({
        firstName:  residentsTable.firstName,
        lastName:   residentsTable.lastName,
        unitNumber: residentsTable.unitNumber,
        email:      residentsTable.email,
        secEmail:   residentsTable.secEmail,
      })
      .from(residentsTable)
      .where(
        and(
          isNull(residentsTable.archivedAt),
          isNotNull(residentsTable.unitNumber),
        ),
      ),
    db
      .select({ id: residentsTable.id })
      .from(residentsTable)
      .where(isNull(residentsTable.archivedAt)),
  ]);

  const skippedCount = allActive.length - withUnit.length;
  console.log(
    `    ${withUnit.length} residents with a unit number` +
    (skippedCount > 0 ? `  (${skippedCount} skipped — no unit set)` : ""),
  );

  // ── 2. Group by unitNumber ─────────────────────────────────────────────────

  console.log("[2/4] Grouping by unit...");

  const unitMap = new Map<string, UnitGroup>();

  for (const r of withUnit) {
    const raw = r.unitNumber!.trim();
    if (!raw) continue;

    // Guard: if slugify produces an empty string (unit number contains only
    // special characters, e.g. "!!!"), makeEmployeeNumber returns "unit:" and
    // all such units would collide on the same stable key. Skip them.
    if (!slugify(raw)) {
      console.warn(`    [WARN] skipping unit "${r.unitNumber}" — slugifies to empty string (no alphanumeric chars)`);
      continue;
    }

    const key = raw.toLowerCase();
    if (!unitMap.has(key)) {
      unitMap.set(key, {
        rawUnit:        raw,
        displayName:    makeDisplayName(raw),
        employeeNumber: makeEmployeeNumber(raw),
        primaryEmail:   null,
        allEmails:      [],
        residentNames:  [],
        residentCount:  0,
      });
    }

    const g = unitMap.get(key)!;
    g.residentCount++;
    g.residentNames.push(`${r.firstName} ${r.lastName}`);
    if (r.email)    { g.allEmails.push(r.email);    if (!g.primaryEmail) g.primaryEmail = r.email; }
    if (r.secEmail) { g.allEmails.push(r.secEmail); }
  }

  const units = [...unitMap.values()].sort((a, b) =>
    a.displayName.localeCompare(b.displayName),
  );

  console.log(`    ${units.length} unique units identified`);

  // ── Dry-run output ─────────────────────────────────────────────────────────

  if (DRY_RUN) {
    const preview = units.slice(0, 25);
    console.log("\n── Preview (first 25 units) ─────────────────────────────────");
    for (const u of preview) {
      const emails  = [...new Set(u.allEmails)].slice(0, 2).join(", ") || "(no email)";
      const nameCol = u.displayName.padEnd(30);
      const cntCol  = `${u.residentCount} resident${u.residentCount !== 1 ? "s" : ""}`.padEnd(14);
      console.log(`  ${nameCol} ${cntCol} key: ${u.employeeNumber}`);
      console.log(`    emails: ${emails}`);
    }
    if (units.length > 25) {
      console.log(`  … and ${units.length - 25} more units`);
    }

    console.log("\n── Dry-run summary ──────────────────────────────────────────");
    console.log(`  Would create/update:  ${units.length} unit viewer profiles`);
    console.log(`  Residents covered:    ${withUnit.length}`);
    console.log(`  Residents skipped:    ${skippedCount}  (no unit number set)`);
    console.log("\nRe-run without --dry-run to apply.\n");
    await pool.end();
    return;
  }

  // ── 3. Fetch existing unit profiles from UniFi ─────────────────────────────

  console.log("[3/4] Fetching existing UniFi profiles...");

  const allUsers = await fetchAllUnifiUsers();

  const existingMap = new Map<string, string>(); // employeeNumber → unifiUserId
  for (const u of allUsers) {
    if (u.employee_number?.startsWith("unit:")) {
      existingMap.set(u.employee_number, u.id);
    }
  }

  console.log(
    `    ${allUsers.length} total users on controller` +
    `  (${existingMap.size} existing unit profiles)`,
  );

  // ── 4. Create / update unit viewer profiles ────────────────────────────────

  console.log("[4/4] Syncing unit profiles...\n");

  let created = 0;
  let updated = 0;
  let failed  = 0;

  for (let i = 0; i < units.length; i++) {
    const unit       = units[i]!;
    const existingId = existingMap.get(unit.employeeNumber);
    const uniqueEmails = [...new Set(unit.allEmails.filter(Boolean))];

    const payload = {
      first_name:      unit.displayName,
      last_name:       "",
      employee_number: unit.employeeNumber,
      user_type:       USER_TYPE,
      ...(unit.primaryEmail ? { user_email: unit.primaryEmail } : {}),
    };

    try {
      if (existingId) {
        await unifiReq("PUT", `${ACCESS_API}/users/${existingId}`, payload);
        await sleep(DELAY_MS);
        updated++;
        const cnt = `${unit.residentCount} resident${unit.residentCount !== 1 ? "s" : ""}`;
        console.log(`  ✓ updated  ${unit.displayName}  (${cnt})`);
      } else {
        const result = await unifiReq<UnifiCreateResponse>(
          "POST",
          `${ACCESS_API}/users`,
          payload,
        );
        await sleep(DELAY_MS);

        // UniFi sometimes returns HTTP 200 with an error code in the body instead
        // of using a non-2xx status. Treat known error codes as failures.
        if (result.code && result.code !== "SUCCESS") {
          const detail = result.msg ?? result.code;
          if (result.code === "CODE_ADMIN_EMAIL_EXIST") {
            throw new Error(
              `email conflict in UniFi (CODE_ADMIN_EMAIL_EXIST) — a different profile already uses this unit's email. ` +
              `Remove the conflicting profile from the UniFi dashboard and re-run.`,
            );
          }
          throw new Error(`UniFi rejected create: ${detail}`);
        }

        const newId = result.data?.id;
        if (!newId) {
          throw new Error(
            `UniFi returned no user ID after create (response: ${JSON.stringify(result)})`,
          );
        }

        created++;
        const cnt = `${unit.residentCount} resident${unit.residentCount !== 1 ? "s" : ""}`;
        console.log(`  + created  ${unit.displayName}  (${cnt})`);

        // Best-effort: invite additional resident emails so they receive calls.
        // POST /users/:id/invitations is not available on all firmware versions —
        // failures are silently ignored and do not affect the unit profile itself.
        //
        // Filter by value (not slice(1)) because primaryEmail is the first r.email
        // seen for the unit, but uniqueEmails is ordered by insertion into allEmails
        // (which includes secEmails). When the first resident has only a secEmail,
        // uniqueEmails[0] would be that secEmail — not primaryEmail — so slice(1)
        // would wrongly skip it and invite the primary instead.
        const inviteEmails = uniqueEmails.filter((e) => e !== unit.primaryEmail);
        if (newId && inviteEmails.length > 0) {
          for (const email of inviteEmails) {
            try {
              await unifiReq(
                "POST",
                `${ACCESS_API}/users/${newId}/invitations`,
                { email },
              );
              await sleep(DELAY_MS);
            } catch {
              // Non-fatal — firmware may not support this endpoint
            }
          }
        }
      }
    } catch (err) {
      failed++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`  ✗ failed   ${unit.displayName}: ${msg}`);
    }

    // Pause between batches to avoid flooding the controller
    const isLast = i === units.length - 1;
    if (!isLast && (i + 1) % BATCH_SIZE === 0) {
      process.stdout.write(
        `    ⏸  batch pause (${BATCH_PAUSE}ms) after ${i + 1}/${units.length} units…\n`,
      );
      await sleep(BATCH_PAUSE);
    }
  }

  // ── Summary ────────────────────────────────────────────────────────────────

  console.log("\n╔══════════════════════════════════════════════════════╗");
  console.log("║  Sync complete                                       ║");
  console.log("╠══════════════════════════════════════════════════════╣");
  console.log(`║  Created:           ${String(created).padEnd(32)} ║`);
  console.log(`║  Updated:           ${String(updated).padEnd(32)} ║`);
  console.log(`║  Failed:            ${String(failed).padEnd(32)} ║`);
  console.log(`║  Skipped (no unit): ${String(skippedCount).padEnd(32)} ║`);
  console.log("╚══════════════════════════════════════════════════════╝\n");

  await pool.end();

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("\n[FATAL]", err instanceof Error ? err.message : err);
  pool.end().catch(() => {});
  process.exit(1);
});
