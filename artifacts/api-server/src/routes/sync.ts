import { Router, type IRouter } from "express";
import { eq, and, or } from "drizzle-orm";
import { db, residentsTable } from "@workspace/db";
import { fetchUnifiPolicies, isUnifiConfigured, unifiProbe } from "../lib/unifi";

const router: IRouter = Router();

router.get("/sync/status", async (_req, res): Promise<void> => {
  const residents = await db.select({
    syncStatus: residentsTable.syncStatus,
    syncedAt: residentsTable.syncedAt,
  }).from(residentsTable);

  const counts = { synced: 0, pending: 0, error: 0, notSynced: 0 };
  let lastSyncAt: Date | null = null;

  for (const r of residents) {
    if (r.syncStatus === "synced") counts.synced++;
    else if (r.syncStatus === "pending") counts.pending++;
    else if (r.syncStatus === "error") counts.error++;
    else counts.notSynced++;

    if (r.syncedAt && (!lastSyncAt || r.syncedAt > lastSyncAt)) {
      lastSyncAt = r.syncedAt;
    }
  }

  res.json({
    ...counts,
    unifiConnected: isUnifiConfigured(),
    lastSyncAt,
  });
});

router.post("/sync/residents", async (_req, res): Promise<void> => {
  const pending = await db
    .select()
    .from(residentsTable)
    .where(or(eq(residentsTable.syncStatus, "pending"), eq(residentsTable.syncStatus, "error"), eq(residentsTable.syncStatus, "not_synced")));

  const results = [];
  let succeeded = 0;
  let failed = 0;

  for (const resident of pending) {
    try {
      const { syncResidentToUnifi } = await import("../lib/unifi");
      const unifiUserId = await syncResidentToUnifi(resident);
      const syncedAt = new Date();
      await db.update(residentsTable)
        .set({ syncStatus: "synced", unifiUserId, syncError: null, syncedAt })
        .where(eq(residentsTable.id, resident.id));

      results.push({ success: true, residentId: resident.id, unifiUserId, message: "Synced", syncedAt });
      succeeded++;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      const syncedAt = new Date();
      await db.update(residentsTable)
        .set({ syncStatus: "error", syncError: message, syncedAt })
        .where(eq(residentsTable.id, resident.id));

      results.push({ success: false, residentId: resident.id, unifiUserId: null, message, syncedAt });
      failed++;
    }
  }

  res.json({ total: pending.length, succeeded, failed, results });
});

router.get("/sync/unifi-policies", async (_req, res): Promise<void> => {
  if (!isUnifiConfigured()) {
    res.status(503).json({ error: "UniFi credentials not configured" });
    return;
  }

  try {
    const policies = await fetchUnifiPolicies();
    res.json(policies);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    res.status(503).json({ error: `Could not reach UniFi: ${message}` });
  }
});

router.post("/sync/ldap-refresh", async (req, res): Promise<void> => {
  const bridgeUrl = process.env.UNIFI_BRIDGE_URL;
  if (!bridgeUrl) {
    res.status(503).json({ ok: false, message: "Bridge URL not configured (UNIFI_BRIDGE_URL missing)" });
    return;
  }
  try {
    const url = `https://${bridgeUrl}/ldap-refresh`;
    const resp = await fetch(url, { method: "POST", signal: AbortSignal.timeout(8000) });
    const body = await resp.json() as { ok: boolean; message: string; residentCount?: number };
    if (!resp.ok) {
      res.status(503).json({ ok: false, message: body.message || "LDAP refresh failed" });
      return;
    }
    res.json({ ok: true, message: body.message, residentCount: body.residentCount });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    res.status(503).json({ ok: false, message: `Could not reach LDAP server: ${message}` });
  }
});

// ─── LDAP diagnostics — status & log tail ────────────────────────────────────

const BRIDGE_HEADERS = {
  "ngrok-skip-browser-warning": "true",
  "bypass-tunnel-reminder": "1",
};

async function bridgeLdapGet(path: string): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const bridgeUrl = process.env.UNIFI_BRIDGE_URL;
  if (!bridgeUrl) return { ok: false, error: "UNIFI_BRIDGE_URL not configured" };
  try {
    const resp = await fetch(`https://${bridgeUrl}${path}`, {
      headers: BRIDGE_HEADERS,
      signal: AbortSignal.timeout(6000),
    });
    const data = await resp.json();
    return { ok: resp.ok, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Unknown error" };
  }
}

router.get("/sync/ldap-status", async (_req, res): Promise<void> => {
  const result = await bridgeLdapGet("/ldap-status");
  if (!result.ok) {
    res.status(503).json({ ok: false, message: result.error ?? "LDAP server unreachable" });
    return;
  }
  res.json(result.data);
});

router.get("/sync/ldap-logs", async (req, res): Promise<void> => {
  const n = req.query["n"] ?? "80";
  const result = await bridgeLdapGet(`/ldap-logs?n=${n}`);
  if (!result.ok) {
    res.status(503).json({ ok: false, message: result.error ?? "LDAP server unreachable" });
    return;
  }
  res.json(result.data);
});

router.get("/sync/download/:script", async (req, res): Promise<void> => {
  const { readFileSync } = await import("fs");
  const { resolve } = await import("path");
  const allowed: Record<string, string> = {
    "ldap-server": resolve(process.cwd(), "../../scripts/ldap-server/start.js"),
    "bridge": resolve(process.cwd(), "../../scripts/unifi-proxy/start.js"),
  };
  const filePath = allowed[req.params.script];
  if (!filePath) { res.status(404).json({ error: "Unknown script" }); return; }
  try {
    const content = readFileSync(filePath, "utf8");
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${req.params.script === "ldap-server" ? "start.js" : "start.js"}"`);
    res.send(content);
  } catch {
    res.status(500).json({ error: "Could not read file" });
  }
});

router.get("/sync/unifi-debug", async (_req, res): Promise<void> => {
  const results = await unifiProbe([
    "/api/v1/developer/access_policies",
    "/api/v1/access_policies",
    "/api/v1/developer/spaces",
    "/api/v1/developer/users",
    "/api/v1/",
    "/api/v1/developer/",
  ]);
  res.json({ host: process.env.UNIFI_HOST ?? "(not set)", tokenSet: !!(process.env.UNIFI_API_TOKEN), results });
});

export default router;
