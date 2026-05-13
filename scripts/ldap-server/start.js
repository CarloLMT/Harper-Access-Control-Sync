/**
 * ResiSync LDAP Directory Server
 *
 * Exposes Harpers Preserve residents as an LDAP directory so UniFi's
 * "Consolidated People Management → LDAP" can sync them into Site Manager.
 *
 * Usage:
 *   node start.js --api-url https://YOUR-DOMAIN/api --bind-password secret
 *
 * Options:
 *   --api-url        ResiSync API base URL  (required)
 *   --bind-password  Password UniFi uses to bind as admin  (required)
 *   --port           LDAP port to listen on  (default: 1389)
 *   --base-dn        LDAP base DN  (default: dc=resisync,dc=local)
 *   --bind-dn        Admin bind DN  (default: cn=admin,<base-dn>)
 *   --cache-ttl      Seconds to cache resident list  (default: 30)
 *
 * ngrok TCP tunnel (run in a separate window):
 *   ngrok tcp 1389
 *
 * Then point UniFi LDAP at: ldap://<ngrok-tcp-host>:<ngrok-tcp-port>
 */

"use strict";

const ldap = require("ldapjs");
const https = require("https");
const http  = require("http");

// ─── Parse args ──────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);

function getArg(name, fallback) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback;
}

const API_URL       = getArg("--api-url",       process.env.RESISYNC_API_URL || "");
const BIND_PASSWORD = getArg("--bind-password",  process.env.LDAP_BIND_PASSWORD || "");
const PORT          = parseInt(getArg("--port",  process.env.LDAP_PORT || "1389"), 10);
const BASE_DN       = getArg("--base-dn",        "dc=resisync,dc=local");
const BIND_DN       = getArg("--bind-dn",        `cn=admin,${BASE_DN}`);
const CACHE_TTL_MS  = parseInt(getArg("--cache-ttl", "30"), 10) * 1000;

if (!API_URL) {
  console.error("[ERROR] --api-url is required. Example: --api-url https://abc.replit.dev/api");
  process.exit(1);
}
if (!BIND_PASSWORD) {
  console.error("[ERROR] --bind-password is required.");
  process.exit(1);
}

const RESIDENTS_OU_DN = `ou=residents,${BASE_DN}`;

// ─── Resident cache ───────────────────────────────────────────────────────────

let cache = { residents: [], fetchedAt: 0 };

async function fetchResidents() {
  const now = Date.now();
  if (now - cache.fetchedAt < CACHE_TTL_MS) return cache.residents;

  return new Promise((resolve, reject) => {
    const url = `${API_URL}/residents`;
    const mod = url.startsWith("https") ? https : http;
    const req = mod.get(url, { rejectUnauthorized: false }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => {
        try {
          const residents = JSON.parse(data);
          if (!Array.isArray(residents)) throw new Error("Unexpected response: " + data.slice(0, 200));
          cache = { residents, fetchedAt: Date.now() };
          console.log(`[LDAP] Fetched ${residents.length} residents from API`);
          resolve(residents);
        } catch (e) {
          console.error("[LDAP] Failed to parse residents:", e.message);
          resolve(cache.residents); // return stale on parse error
        }
      });
    });
    req.on("error", (e) => {
      console.error("[LDAP] API fetch error:", e.message);
      resolve(cache.residents); // return stale on network error
    });
    req.setTimeout(10000, () => { req.destroy(); resolve(cache.residents); });
  });
}

// ─── Map resident → LDAP attributes ──────────────────────────────────────────

function residentToDN(r) {
  return `uid=${r.id},${RESIDENTS_OU_DN}`;
}

function residentToEntry(r) {
  const cn = `${r.firstName} ${r.lastName}`.trim();
  // Include both inetOrgPerson (OpenLDAP) and "user" (Active Directory) objectClasses
  // so UniFi's hardcoded filter matches regardless of which schema it expects.
  const attrs = {
    objectClass:   ["top", "person", "organizationalPerson", "inetOrgPerson", "user"],
    cn:            cn,
    name:          cn,
    sn:            r.lastName  || cn,
    givenName:     r.firstName || "",
    displayName:   cn,
    uid:           String(r.id),
    sAMAccountName: r.email || `resident_${r.id}`,
    userPrincipalName: r.email || `resident_${r.id}@resisync.local`,
    mail:          r.email || "",
  };
  if (r.phone)       attrs.telephoneNumber  = r.phone;
  if (r.unitNumber)  attrs.roomNumber       = r.unitNumber;
  if (r.address)     attrs.street           = r.address;
  if (r.role)        attrs.title            = r.role;
  return attrs;
}

// ─── Filter matching ──────────────────────────────────────────────────────────

function matchesFilter(filter, attrs) {
  if (!filter) return true;
  const type = filter.type !== undefined ? filter.type : (filter.constructor && filter.constructor.name);

  // ldapjs provides parsed filter objects; walk them recursively
  if (filter.matches) {
    try { return filter.matches(attrs); } catch { return true; }
  }
  return true;
}

// ─── HTTP management server ───────────────────────────────────────────────────
// Listens on MGMT_PORT (default 8098). Routes:
//   GET  /status  → current cache info
//   POST /refresh → clear cache + pre-fetch residents

const MGMT_PORT = parseInt(getArg("--mgmt-port", process.env.LDAP_MGMT_PORT || "8098"), 10);

const mgmtServer = http.createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (req.method === "GET" && req.url === "/status") {
    res.end(JSON.stringify({
      ok: true,
      cachedResidents: cache.residents.length,
      fetchedAt: cache.fetchedAt ? new Date(cache.fetchedAt).toISOString() : null,
      cacheAgeMs: cache.fetchedAt ? Date.now() - cache.fetchedAt : null,
    }));
    return;
  }

  if (req.method === "POST" && req.url === "/refresh") {
    cache = { residents: [], fetchedAt: 0 };
    console.log("[LDAP] Cache cleared by management request — pre-fetching...");
    const residents = await fetchResidents();
    console.log(`[LDAP] Pre-fetched ${residents.length} residents after cache clear`);
    res.end(JSON.stringify({ ok: true, residentCount: residents.length, message: "Cache refreshed" }));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ ok: false, message: "Not found" }));
});

mgmtServer.listen(MGMT_PORT, "127.0.0.1", () => {
  console.log(`[LDAP] Management HTTP on http://127.0.0.1:${MGMT_PORT} (POST /refresh, GET /status)`);
});

// ─── Create LDAP server ───────────────────────────────────────────────────────

const server = ldap.createServer();

// BIND — authenticate the admin user
server.bind(BIND_DN, (req, res, next) => {
  const provided = req.credentials;
  if (provided !== BIND_PASSWORD) {
    console.log(`[LDAP] BIND failed for ${req.dn.toString()}`);
    return next(new ldap.InvalidCredentialsError());
  }
  console.log(`[LDAP] BIND OK for ${req.dn.toString()}`);
  res.end();
  return next();
});

// Also allow anonymous bind (some clients do this first)
server.bind(BASE_DN, (req, res, next) => {
  res.end();
  return next();
});

// SEARCH on the residents OU
server.search(RESIDENTS_OU_DN, async (req, res, next) => {
  console.log(`[LDAP] SEARCH OU base=${req.dn} scope=${req.scope} filter="${req.filter}" attrs=${JSON.stringify(req.attributes)}`);

  let residents;
  try { residents = await fetchResidents(); }
  catch (e) { return next(new ldap.OtherError(e.message)); }

  // OU entry itself
  if (req.scope === "base" || req.scope === 0) {
    res.send({
      dn: RESIDENTS_OU_DN,
      attributes: { objectClass: ["top", "organizationalUnit"], ou: "residents" },
    });
    res.end();
    return next();
  }

  // Return matching residents
  let sentCount = 0;
  for (const r of residents) {
    const dn    = residentToDN(r);
    const attrs = residentToEntry(r);

    let matches = true;
    try {
      matches = req.filter.matches(attrs);
      if (!matches) {
        console.log(`[LDAP] SKIP uid=${r.id} (${attrs.cn}) — filter did not match. filter="${req.filter}" mail="${attrs.mail}"`);
      }
    } catch (e) {
      console.log(`[LDAP] filter.matches() threw for uid=${r.id}: ${e.message} — sending anyway`);
      matches = true;
    }
    if (!matches) continue;

    res.send({ dn, attributes: attrs });
    sentCount++;
  }

  console.log(`[LDAP] SEARCH OU done — sent ${sentCount}/${residents.length} entries`);
  res.end();
  return next();
});

// SEARCH on the base DN (UniFi may search from root)
server.search(BASE_DN, async (req, res, next) => {
  console.log(`[LDAP] SEARCH ROOT base=${req.dn} scope=${req.scope} filter="${req.filter}" attrs=${JSON.stringify(req.attributes)}`);

  // Send the base entry
  res.send({
    dn: BASE_DN,
    attributes: { objectClass: ["top", "domain", "dcObject", "organization"], dc: "resisync", o: "ResiSync" },
  });

  // If scope is base, stop here
  if (req.scope === "base" || req.scope === 0) {
    res.end();
    return next();
  }

  // Send OU entry
  res.send({
    dn: RESIDENTS_OU_DN,
    attributes: { objectClass: ["top", "organizationalUnit"], ou: "residents" },
  });

  // Send residents
  let residents;
  try { residents = await fetchResidents(); }
  catch (e) { return next(new ldap.OtherError(e.message)); }

  let sentCount = 0;
  for (const r of residents) {
    const dn    = residentToDN(r);
    const attrs = residentToEntry(r);
    let matches = true;
    try {
      matches = req.filter.matches(attrs);
      if (!matches) {
        console.log(`[LDAP] SKIP uid=${r.id} (${attrs.cn}) — filter did not match. filter="${req.filter}" mail="${attrs.mail}"`);
      }
    } catch (e) {
      console.log(`[LDAP] filter.matches() threw for uid=${r.id}: ${e.message} — sending anyway`);
      matches = true;
    }
    if (!matches) continue;
    res.send({ dn, attributes: attrs });
    sentCount++;
  }

  console.log(`[LDAP] SEARCH ROOT done — sent ${sentCount}/${residents.length} resident entries`);
  res.end();
  return next();
});

// ─── Start ────────────────────────────────────────────────────────────────────

server.listen(PORT, "0.0.0.0", () => {
  console.log("");
  console.log("╔══════════════════════════════════════════════════════╗");
  console.log("║        ResiSync LDAP Directory Server                ║");
  console.log("╠══════════════════════════════════════════════════════╣");
  console.log(`║  Listening on   : ldap://0.0.0.0:${PORT}                ║`);
  console.log(`║  Base DN        : ${BASE_DN}`);
  console.log(`║  Admin DN       : ${BIND_DN}`);
  console.log(`║  Residents OU   : ${RESIDENTS_OU_DN}`);
  console.log(`║  API source     : ${API_URL}`);
  console.log(`║  Cache TTL      : ${CACHE_TTL_MS / 1000}s`);
  console.log("╠══════════════════════════════════════════════════════╣");
  console.log("║  Next: run ngrok TCP tunnel in a new window:         ║");
  console.log(`║    ngrok tcp ${PORT}                                    ║`);
  console.log("║  Then configure UniFi LDAP with:                     ║");
  console.log("║    Server URL   : ldap://<ngrok-tcp-host>:<port>     ║");
  console.log(`║    Base DN      : ${RESIDENTS_OU_DN}`);
  console.log(`║    Bind DN      : ${BIND_DN}`);
  console.log("║    Bind Password: (your --bind-password value)       ║");
  console.log("║    User filter  : (objectClass=inetOrgPerson)        ║");
  console.log("║    Username attr: mail                                ║");
  console.log("╚══════════════════════════════════════════════════════╝");
  console.log("");
});

server.on("error", (err) => {
  console.error("[LDAP] Server error:", err.message);
});

process.on("SIGINT", () => {
  console.log("\n[LDAP] Shutting down...");
  process.exit(0);
});
