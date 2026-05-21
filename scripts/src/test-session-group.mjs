/**
 * Exhaustive group assignment probe — tries every plausible endpoint/field variant.
 */
import https from "node:https";

const HOST = (process.env.UNIFI_HOST ?? "").replace(/^https?:\/\//, "").replace(/\/$/, "").split(":")[0];
const TOKEN = process.env.UNIFI_API_TOKEN_PALMETTO_NVR;
const SITE = "palmetto-nvr";

function r(method, path, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : undefined;
    https.request({
      hostname: HOST, port: 443, path, method,
      rejectUnauthorized: false,
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": TOKEN,
        "X-Site-Id": SITE,
        ...extraHeaders,
        ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}),
      },
    }, (res) => {
      let raw = "";
      res.on("data", c => raw += c);
      res.on("end", () => {
        let parsed; try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        resolve({ status: res.statusCode, parsed });
      });
    }).on("error", reject).end(data);
  });
}

// Discover groups
const groupsRes = await r("GET", "/api/v1/developer/user_groups?page_size=200");
const group = (groupsRes.parsed?.data ?? []).find(g => g.name.trim().toLowerCase() === "residents");
console.log(`Residents group: ${group?.id}`);
console.log(`Full group object keys: ${Object.keys(group ?? {}).join(", ")}`);

// Create temp user
const cu = await r("POST", "/api/v1/developer/users", {
  first_name: "ZZZ_Probe", last_name: "DeleteMe", user_type: "EMPLOYEE",
});
const uid = cu.parsed?.data?.id;
console.log(`Temp user: ${uid}\n`);
if (!uid || !group) { console.log("Setup failed"); process.exit(1); }

await new Promise(res => setTimeout(res, 400));

// Get the full current user object so we can PUT it back with group ids
const fetchedUser = (await r("GET", `/api/v1/developer/users/${uid}`)).parsed?.data ?? {};
const userKeys = Object.keys(fetchedUser);
console.log(`User object keys: ${userKeys.join(", ")}\n`);

async function check(label, method, path, body) {
  const res = await r(method, path, body);
  const code = res.parsed?.code ?? "-";
  const after = await r("GET", `/api/v1/developer/user_groups/${group.id}/users`);
  const found = (after.parsed?.data ?? []).some(u => u.id === uid);
  console.log(`[${label}] ${method} ${path.replace(uid, "<uid>").replace(group.id, "<gid>")} → ${res.status} ${code} | in group: ${found ? "✅ YES" : "❌ NO"}`);
  return found;
}

// A: PUT user with just user_group_ids
await check("A", "PUT", `/api/v1/developer/users/${uid}`, { user_group_ids: [group.id] });

// B: PUT user with full object + user_group_ids overridden
await check("B", "PUT", `/api/v1/developer/users/${uid}`, { ...fetchedUser, user_group_ids: [group.id] });

// C: PUT user with group_ids (alternate field name)
await check("C", "PUT", `/api/v1/developer/users/${uid}`, { group_ids: [group.id] });

// D: POST to user_groups/{id}/users with member_ids
await check("D", "POST", `/api/v1/developer/user_groups/${group.id}/users`, { member_ids: [uid] });

// E: POST to user_groups/{id}/users with members array of objects
await check("E", "POST", `/api/v1/developer/user_groups/${group.id}/users`, { members: [{ id: uid }] });

// F: PUT to user_groups/{id}/users with user_ids
await check("F", "PUT", `/api/v1/developer/user_groups/${group.id}/users`, { user_ids: [uid] });

// G: PUT to user_groups/{id} with members field
await check("G", "PUT", `/api/v1/developer/user_groups/${group.id}`, { ...group, member_ids: [uid] });

// H: probe /access/ prefixed path
const hRes = await r("GET", `/api/v1/developer/access/user_groups?page_size=10`);
console.log(`\n[H] /access/user_groups probe → ${hRes.status} ${hRes.parsed?.code ?? String(hRes.parsed).slice(0,50)}`);

// I: try the UniFi Access local API (different base)
const iRes = await r("GET", `/access/api/v2/user_groups`);
console.log(`[I] /access/api/v2/user_groups probe → ${iRes.status} ${String(iRes.parsed).slice(0,80)}`);

// J: probe what endpoints actually exist
for (const path of ["/api/v1/developer/users", "/api/v1/developer/user_groups", "/api/v2/developer/users", "/access/v2/users"]) {
  const res = await r("GET", `${path}?page_size=1`);
  console.log(`[probe] ${path} → ${res.status}`);
}

// Cleanup
await r("DELETE", `/api/v1/developer/users/${uid}`);
console.log("\nTemp user deleted.");
