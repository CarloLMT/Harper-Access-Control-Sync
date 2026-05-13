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

// ─── In-memory log ring buffer ────────────────────────────────────────────────
// Stores the last 200 log lines so the management server can expose them
// remotely (letting Replit check without needing console access).

const LOG_RING = [];
const LOG_RING_MAX = 200;

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  LOG_RING.push(line);
  if (LOG_RING.length > LOG_RING_MAX) LOG_RING.shift();
}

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
          log(`Fetched ${residents.length} residents from API`);
          resolve(residents);
        } catch (e) {
          log(`Failed to parse residents: ${e.message}`);
          resolve(cache.residents);
        }
      });
    });
    req.on("error", (e) => {
      log(`API fetch error: ${e.message}`);
      resolve(cache.residents);
    });
    req.setTimeout(10000, () => { req.destroy(); resolve(cache.residents); });
  });
}

// ─── Map resident → LDAP attributes ──────────────────────────────────────────

function residentUID(r) {
  // Use email localpart as uid (e.g. "john.doe" from "john.doe@example.com").
  // Falls back to "resident_<id>" if no email. Numeric-only uids are rejected
  // by some LDAP clients (including UniFi) as invalid usernames.
  if (r.email) return r.email.split("@")[0].toLowerCase().replace(/[^a-z0-9._-]/g, "_");
  return `resident_${r.id}`;
}

function residentToDN(r) {
  return `uid=${residentUID(r)},${RESIDENTS_OU_DN}`;
}

// Derive a stable UUID from a numeric resident ID.
// Format: 00000000-0000-4000-8000-XXXXXXXXXXXX  (version 4 style, deterministic)
function residentUUID(id) {
  const hex = parseInt(id, 10).toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function residentToEntry(r) {
  const cn = `${r.firstName} ${r.lastName}`.trim();
  // Use res.send(entry, true) (nofiltering=true) when serving these — ldapjs
  // v3 lowercases our attribute keys before comparing against the client's
  // requested attribute list (which keeps its original casing), so mixed-case
  // names like givenName/entryUUID would be silently dropped without nofiltering.
  const attrs = {
    objectClass: ["top", "person", "organizationalPerson", "inetOrgPerson"],
    cn:          cn,
    sn:          r.lastName  || cn,
    givenName:   r.firstName || "",
    displayName: cn,
    uid:         residentUID(r),
    entryUUID:   residentUUID(r.id),
    mail:        r.email || `resident_${r.id}@resisync.local`,
    // memberOf is required by many LDAP clients (including UniFi) to confirm
    // group membership. It is a back-link from the user to their OU/group.
    memberOf:    [`cn=residents,${BASE_DN}`, RESIDENTS_OU_DN],
  };
  if (r.phone)      attrs.telephoneNumber = r.phone;
  if (r.unitNumber) attrs.roomNumber      = r.unitNumber;
  if (r.address)    attrs.street          = r.address;
  if (r.role)       attrs.title           = r.role;
  return attrs;
}

// ─── HTTP management server ───────────────────────────────────────────────────
// Listens on MGMT_PORT (default 8098). Routes:
//   GET  /status  → cache info
//   GET  /logs    → last N LDAP log lines (for remote diagnostics)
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

  if (req.method === "GET" && req.url.startsWith("/logs")) {
    const params = new URL("http://x" + req.url).searchParams;
    const n = Math.min(parseInt(params.get("n") || "50", 10), LOG_RING_MAX);
    res.end(JSON.stringify({
      ok: true,
      lines: LOG_RING.slice(-n),
      total: LOG_RING.length,
    }));
    return;
  }

  if (req.method === "POST" && req.url === "/refresh") {
    cache = { residents: [], fetchedAt: 0 };
    log("Cache cleared by management request — pre-fetching...");
    const residents = await fetchResidents();
    log(`Pre-fetched ${residents.length} residents after cache clear`);
    res.end(JSON.stringify({ ok: true, residentCount: residents.length, message: "Cache refreshed" }));
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ ok: false, message: "Not found" }));
});

mgmtServer.listen(MGMT_PORT, "127.0.0.1", () => {
  log(`Management HTTP on http://127.0.0.1:${MGMT_PORT} (POST /refresh, GET /status, GET /logs)`);
});

// ─── Embedded self-signed TLS certificate (for LDAPS mode) ───────────────────
// Generated with: openssl req -x509 -newkey rsa:2048 ... -days 3650
// UniFi requires "Use SSL Connection" to be checked in the LDAP config to use this.

const TLS_CERT = `-----BEGIN CERTIFICATE-----
MIIDbTCCAlWgAwIBAgIUFHj82kFh/hT1Ij3HcIFfpzbj9tQwDQYJKoZIhvcNAQEL
BQAwODEWMBQGA1UEAwwNcmVzaXN5bmMtbGRhcDERMA8GA1UECgwIUmVzaVN5bmMx
CzAJBgNVBAYTAlVTMB4XDTI2MDUxMzIwMTcxN1oXDTM2MDUxMDIwMTcxN1owODEW
MBQGA1UEAwwNcmVzaXN5bmMtbGRhcDERMA8GA1UECgwIUmVzaVN5bmMxCzAJBgNV
BAYTAlVTMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxLV/n9aCbat/
rD5zEiOw7oR930usvlLBdn4baI+1kAgLe3hAdeMDH4ecDwTRq2VsUxbP1HAaE3F3
9BXaDmAExs+u3CPVdtmA/wBbbYrMj+wIPeRa8g8OBcanbDCm/AcEZvqSTNuOe+H6
WoXKkNLJlfv1g9vqP4+VorPqNJLBMvvE2p3nvVwZDB31rCjJBxD4+EVxt47iLVAJ
rBtpqpwkqJCn9o3RW2qTabDv4YNu9qyfGlxNtPXPUV0p3fpQRyOrpohKE6fi3Q53
I6G3ly9PZkvDgYudjcswkleZYl8T2+BeEi9uNI0LJ1zlNdFHWpyF9MRnrC10/7mr
vun3q85H5QIDAQABo28wbTAdBgNVHQ4EFgQUO75mYWOhAlKy2YGt21Oel0+qhbYw
HwYDVR0jBBgwFoAUO75mYWOhAlKy2YGt21Oel0+qhbYwDwYDVR0TAQH/BAUwAwEB
/zAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwDQYJKoZIhvcNAQELBQADggEB
AIjPAh+ieqIjqJPEM3QErKsUoZ+yHU2D9vNps3QayJjSx+t/ijRsyuzbqlzfs5jQ
R9UK0LACp1irbdUgtuM7W/JM3Qn6spJbJDoMw+yEuxsLomYACmi22pC1LFcHbRSs
fPIM7bPCrOhQ5cgsLLb0MR/mHAxpAVbL9V9dIsRA8FmYurLdORiWBvX3W1I7ok1s
LRBAqq+24jbHAHJ0Wv4kd0V0bgibKiuFxU6yO1NLBfTKurSDioigRwEgVemkxaJt
rBq4xnWtSN3aSSqkpGgxDIKmitOzt2vjT0nobOeygdGwmvZMIfkch8W7g2TaRDcT
3J+1UkCWTcslsm783Snt5Dc=
-----END CERTIFICATE-----`;

const TLS_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDEtX+f1oJtq3+s
PnMSI7DuhH3fS6y+UsF2fhtoj7WQCAt7eEB14wMfh5wPBNGrZWxTFs/UcBoTcXf0
FdoOYATGz67cI9V22YD/AFttisyP7Ag95FryDw4FxqdsMKb8BwRm+pJM24574fpa
hcqQ0smV+/WD2+o/j5Wis+o0ksEy+8Tanee9XBkMHfWsKMkHEPj4RXG3juItUAms
G2mqnCSokKf2jdFbapNpsO/hg272rJ8aXE209c9RXSnd+lBHI6umiEoTp+LdDncj
obeXL09mS8OBi52NyzCSV5liXxPb4F4SL240jQsnXOU10UdanIX0xGesLXT/uau+
6ferzkflAgMBAAECggEACnGWco6JgzgZQbRZGKvzb15ybmIOrFYpdliQrPcATULY
FTiXt4qTdl+VTgjT9vUeELVD2IQRJloeY8OrPZskdce+AWsXoMVAf4lt0T2Oyc9e
yqZum65n8K+Q4QIeQ4A94BfKn7ECehpP1/GFhTXjxQZJDTSmVbSSXb6Onzbxcfrr
LYQyWc3buuOGb8F1TKajopSh6ERf8H0AVCBA0ImyBWVVgCcZ2MP1kwoPHvAKBzRR
SKK9gOSOVBSUEjZg5XJ7XujExltjgVjpzzZgoAkkSVe4ibtaEGb2Sjxlw5q71mSq
s2UbmCpf+O2KQRiT64pXJaEr4lktPE/eOuP5P1/GuwKBgQDlf2vlJ4SEHIMdMgLx
e0GMCu31dbW6HMCd9epa99XHsvGPbwc+4fV11CfmNDSMkr4jldUiLEcyMh1Mjvfi
ptWHajb9m4+UcH0sACYg1pNLzhONgSqUW4SuizT2mOPrFeMLfI7pgMzGWlBUBMhS
2y8HXwiOKbd2mMYqQLQ2vjyJPwKBgQDbbMB+2fTAU4k8z6X3eBjUwqY10VVMDWaj
NrgR1zFyCBliET+S0Lry6VN23FjIU8shk8GKZcRWqkYk1nZoyHxJJBCTt1HQfDU9
vSonlrnvU4BJBhbQouDQlxGRF6dFYl7NCyNxlvL83D284mWevSMPkHMoYRc5e5S9
XPCMHPxh2wKBgQDg+vxT5lyjgqwKV/fIsZM9bY1/v0hKzlsJv4Vibml13veuLCMH
Q051l2kR5QXK9SRPEFijqpKVI8nTPqjF2dWkbbzA+9pSo8Ah/XdjY9d8TeafJwwN
6nX1AmUGhjWRRaCRpycWw/x7SxhKdXHIwDSnXkOt0jmXmwdRbqL8s5v20wKBgASE
P44c5GnVDl0fFRZ79V7jxtISxgOzvuobJTzQxibHveYD3uAhxcdcQCiRLo6pEuRV
C0XTBHCYPqthcryDa/OBd4ni2x9Ef0APFcAM3TTs7hYStwOCZshEY8stxnaqKLNl
yEv9RHEqA2dQ7bCPyhn26jfpj7XSMmSXdigcLKHDAoGAFpccMSDGl/TvqU1NO2X8
0SYXKWvBLmmz09LHI0ShQihBCBZ/lOlIDNefs5nLeskqJszFB0xcXvc8ZtDw8Ux/
QfWOcrBYnOwwWky52GlVfYpuD1vk9xMn0Ty9TUB9Fc7eHLxdfqJr8w8EbaPjxeIM
7guIYHpGE8aGRwm6h7JEQds=
-----END PRIVATE KEY-----`;

// ─── Create LDAP server (LDAPS with embedded self-signed cert) ────────────────
// Using TLS activates a different import code path in UniFi — check
// "Use SSL Connection" in UniFi's LDAP settings to match.

const server = ldap.createServer({ certificate: TLS_CERT, key: TLS_KEY });

// BIND — authenticate the admin user
server.bind(BIND_DN, (req, res, next) => {
  const provided = req.credentials;
  if (provided !== BIND_PASSWORD) {
    log(`BIND FAILED for ${req.dn.toString()} — wrong password`);
    return next(new ldap.InvalidCredentialsError());
  }
  log(`BIND OK for ${req.dn.toString()}`);
  res.end();
  return next();
});

// Also allow anonymous bind (some clients do this first)
server.bind(BASE_DN, (req, res, next) => {
  log(`BIND (anonymous/base) for ${req.dn.toString()}`);
  res.end();
  return next();
});

// ─── Helper: decide what to send based on the LDAP filter ────────────────────
// UniFi runs several searches during its LDAP discovery phase:
//   (objectClass=*)               → directory walk: send DC, OU, and all residents
//   (objectClass=inetOrgPerson)   → people import: send residents only
//   (objectClass=organizationalUnit) → looking for OUs: send the OU entry only
//   (objectClass=groupOfNames)    → looking for groups: send nothing (we have none)
//
// We bypass ldapjs filter.matches() (which can silently drop array-valued
// attributes like objectClass) and do our own simple routing instead.

function filterWantsClass(filter, cls) {
  return filter.toString().toLowerCase().includes(`objectclass=${cls.toLowerCase()}`);
}

async function handleSearch(req, res, next, context, { sendDC = false } = {}) {
  const filterStr = req.filter.toString();
  log(`SEARCH [${context}] base="${req.dn}" scope=${req.scope} filter="${filterStr}" attrs=${JSON.stringify(req.attributes)}`);

  if (req.scope === "base" || req.scope === 0) {
    // Base-scope: just confirm the entry exists, send nothing extra
    log(`SEARCH [${context}] scope=base — done`);
    res.end();
    return next();
  }

  // DC root entry
  if (sendDC) {
    res.send({
      dn: BASE_DN,
      attributes: { objectClass: ["top", "domain", "dcObject", "organization"], dc: "resisync", o: "ResiSync" },
    });
  }

  // OU entry
  const wantsOU      = filterWantsClass(filterStr, "organizationalUnit");
  const wantsGroup   = filterWantsClass(filterStr, "groupOfNames") || filterWantsClass(filterStr, "groupOfUniqueNames") || filterWantsClass(filterStr, "posixGroup");
  const wantsPerson  = filterWantsClass(filterStr, "inetOrgPerson") || filterWantsClass(filterStr, "person");
  const wantsAll     = filterStr === "(objectclass=*)" || filterStr === "(objectClass=*)";

  // Fetch residents early so we can include member DNs in OU/group responses
  let residents = [];
  try { residents = await fetchResidents(); }
  catch (e) { return next(new ldap.OtherError(e.message)); }

  const memberDNs = residents.map(residentToDN);

  if (wantsOU || wantsAll) {
    res.send({
      dn: RESIDENTS_OU_DN,
      attributes: {
        objectClass: ["top", "organizationalUnit"],
        ou:          "residents",
        cn:          "Residents",
        entryUUID:   "00000000-0000-4000-8000-000000000000",
        member:      memberDNs.length > 0 ? memberDNs : [""],
      },
    }, true);
    log(`SEARCH [${context}] sent OU entry with ${memberDNs.length} member(s)`);
  }

  if (wantsGroup) {
    res.send({
      dn: `cn=residents,${BASE_DN}`,
      attributes: {
        objectClass: ["top", "groupOfNames"],
        cn:          "residents",
        entryUUID:   "00000000-0000-4000-8000-000000000001",
        member:      memberDNs.length > 0 ? memberDNs : [""],
      },
    }, true);
    log(`SEARCH [${context}] sent groupOfNames entry with ${memberDNs.length} member(s)`);
    res.end();
    return next();
  }

  if (wantsPerson || wantsAll) {
    let sentCount = 0;
    for (const r of residents) {
      res.send({ dn: residentToDN(r), attributes: residentToEntry(r) }, true);
      sentCount++;
    }
    log(`SEARCH [${context}] done — sent ${sentCount} residents`);
  } else {
    log(`SEARCH [${context}] filter "${filterStr}" — OU sent, no people entries for this filter`);
  }

  res.end();
  return next();
}

// SEARCH on the residents OU (also handles base-scope lookups for individual residents)
server.search(RESIDENTS_OU_DN, async (req, res, next) => {
  if (req.scope === "base" || req.scope === 0) {
    // UniFi may do a base-scope lookup on a specific resident DN (e.g. uid=9,ou=residents,...)
    // to resolve group members. Return the actual entry if the DN matches a resident.
    const dnStr = req.dn.toString();
    const uidMatch = dnStr.match(/^uid=([^,]+),/i);
    if (uidMatch) {
      let residents;
      try { residents = await fetchResidents(); } catch (e) { residents = []; }
      const resident = residents.find(r => residentUID(r) === uidMatch[1]);
      if (resident) {
        res.send({ dn: residentToDN(resident), attributes: residentToEntry(resident) }, true);
        log(`SEARCH [OU base-lookup] uid=${uidMatch[1]} — found, returned entry`);
      } else {
        log(`SEARCH [OU base-lookup] uid=${uidMatch[1]} — not found`);
      }
    } else {
      // Lookup on the OU itself — return the OU entry
      res.send({
        dn: RESIDENTS_OU_DN,
        attributes: { objectClass: ["top", "organizationalUnit"], ou: "residents" },
      }, true);
      log(`SEARCH [OU base] — returned OU entry`);
    }
    res.end();
    return next();
  }
  return handleSearch(req, res, next, "OU subtree");
});

// SEARCH on the base DN (UniFi may search from root)
server.search(BASE_DN, (req, res, next) => handleSearch(req, res, next, "ROOT subtree", { sendDC: true }));

// Catch-all: log any searches that don't match our registered DNs
server.search("", (req, res, next) => {
  log(`UNHANDLED SEARCH base="${req.dn}" scope=${req.scope} filter="${req.filter}" — returning empty`);
  res.end();
  return next();
});

// ─── Start ────────────────────────────────────────────────────────────────────

server.listen(PORT, "0.0.0.0", () => {
  log(`LDAP listening on 0.0.0.0:${PORT}`);
  log(`Base DN        : ${BASE_DN}`);
  log(`Admin bind DN  : ${BIND_DN}`);
  log(`Residents OU   : ${RESIDENTS_OU_DN}`);
  log(`API source     : ${API_URL}`);
  log(`Cache TTL      : ${CACHE_TTL_MS / 1000}s`);
  console.log("");
  console.log("╔══════════════════════════════════════════════════════╗");
  console.log("║        ResiSync LDAP Directory Server                ║");
  console.log("╠══════════════════════════════════════════════════════╣");
  console.log(`║  Listening on   : ldap://0.0.0.0:${PORT}                ║`);
  console.log(`║  Base DN        : ${BASE_DN}`);
  console.log(`║  Admin DN       : ${BIND_DN}`);
  console.log(`║  Residents OU   : ${RESIDENTS_OU_DN}`);
  console.log(`║  API source     : ${API_URL}`);
  console.log("╠══════════════════════════════════════════════════════╣");
  console.log("║  ngrok TCP tunnel (new window):                      ║");
  console.log(`║    ngrok tcp ${PORT}                                    ║`);
  console.log("╚══════════════════════════════════════════════════════╝");
  console.log("");
});

server.on("error", (err) => {
  log(`Server error: ${err.message}`);
});

process.on("SIGINT", () => {
  log("Shutting down...");
  process.exit(0);
});
