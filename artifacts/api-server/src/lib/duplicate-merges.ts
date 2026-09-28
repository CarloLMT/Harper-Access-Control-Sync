import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pool } from "@workspace/db";
import { readDiscoveryInventory } from "./duplicate-discovery";
import { createSiteClient, type UnifiSiteClient, type UnifiUser } from "./unifi";
import { resolveVerificationIdentity } from "./console-verification";
import { readUserPlateInventory } from "./unifi-license-plates";
import { createVerifiedMergeBackup } from "./duplicate-backup";
import { applyMergeRemoteTarget } from "./duplicate-remote-stage";
import { assertDuplicateCredentialOwnership, assertDuplicateDistinctIdentity, transferDuplicateLocalRows } from "./duplicate-local-transfer";
import { acquireDuplicateWriteBarrier, type DuplicateBarrierRelease } from "./duplicate-write-barrier";
import { runBackgroundOperation } from "./dev-maintenance";
import { CONTACT_FIELDS, distinctCredentialCount, executionBlocker, fingerprint, parseCandidateCsv, planLocal, recommendPrimary, sameIdentity,
  type CandidateGroup, type Resolution, type Row } from "./duplicate-planner";

type Queryable = Pick<typeof pool, "query">;
const TTL = 15 * 60_000;
const CHILD_TABLES = ["credentials", "vehicles", "resident_access_policies", "resident_groups", "resident_unifi_accounts",
  "access_events", "tickets", "console_verification_results", "sync_batch_members", "tenant_registrations"];
const now = () => new Date().toISOString();
export class DuplicateError extends Error { constructor(message: string, readonly status = 409) { super(message); } }
export async function getDocument(id: string, kind?: string): Promise<Row> {
  const { rows } = await pool.query("SELECT * FROM duplicate_documents WHERE id=$1", [id]);
  if (!rows[0] || kind && rows[0].kind !== kind) throw new DuplicateError("Duplicate review record not found.", 404);
  return rows[0].payload;
}
async function saveDocument(id: string, kind: string, payload: Row, actor: number, tx: Queryable = pool) {
  await tx.query(`INSERT INTO duplicate_documents(id,kind,actor_id,payload) VALUES($1,$2,$3,$4)
    ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()`, [id, kind, actor, JSON.stringify(payload)]);
}
export async function listDocuments(kind: string, reportId?: string) {
  const { rows } = await pool.query(`SELECT payload FROM duplicate_documents WHERE kind=$1
    AND ($2::text IS NULL OR payload->>'reportId'=$2) ORDER BY created_at DESC LIMIT 250`, [kind, reportId ?? null]);
  return rows.map(r => kind === "batch" ? batchPublic(r.payload) : publicDocument(r.payload));
}
export async function scanDatabase(actor: number, onlyIfMissing = false) {
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('duplicate-database-scan',0))");
    if (onlyIfMissing) {
      const existing = await tx.query("SELECT payload FROM duplicate_documents WHERE kind='batch' AND payload->>'source'='database' ORDER BY created_at DESC LIMIT 1");
      if (existing.rows[0]) {
        const saved = existing.rows[0].payload;
        const reports = await tx.query("SELECT id FROM duplicate_documents WHERE kind='report' AND payload->>'batchId'=$1 ORDER BY created_at DESC LIMIT 1", [saved.id]);
        await tx.query("COMMIT");
        return { ...batchPublic(saved), latestReportId: reports.rows[0]?.id ?? null };
      }
    }
    const inventory = await readDiscoveryInventory(sql => tx.query(sql));
    const doc = { ...inventory, id: randomUUID(), createdAt: now() };
    await saveDocument(doc.id, "batch", doc, actor, tx);
    await tx.query("COMMIT");
    return batchPublic(doc);
  } catch (error) { await tx.query("ROLLBACK"); throw error; }
  finally { tx.release(); }
}
export async function getOperation(id: string): Promise<Row> {
  await getDocument(id, "operation");
  const connection = await pool.connect();
  let acquired = false;
  try {
    const lock = await connection.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS ok", [`duplicate-operation:${id}`]);
    acquired = lock.rows[0].ok;
    const op = await getDocument(id, "operation");
    if (lock.rows[0].ok) {
      try {
        if (op.status === "running") {
          op.workerToken = randomUUID(); // fence a worker whose DB session died
          op.status = "needs_recovery";
          op.error = "Worker interrupted. Resident locks remain held. Retry performs fresh remote readback, never an assumed rollback.";
          op.updatedAt = now();
          await saveDocument(id, "operation", op, op.actor, connection);
        }
      } finally { /* lock released below, including failed document reads */ }
    }
    return publicDocument(op);
  } finally {
    if (acquired) await connection.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [`duplicate-operation:${id}`]);
    connection.release();
  }
}
export async function operationAudit(id: string) {
  const op = await getDocument(id, "operation");
  const report = await getDocument(op.reportId, "report");
  const plan = report.privatePlan.find((p: Row) => p.group === op.group);
  return { id, actor: op.actor, createdAt: op.createdAt, before: op.before ?? plan?.tables, after: op.after ?? null,
    remoteSnapshots: { before: plan?.privateSites.map((s: Row) => ({ siteId: s.site.id, user: s.before, policies: s.beforePolicies })),
      after: op.remoteSnapshots ?? [] },
    backupReference: op.backupReference, recovery: op.recovery ?? null };
}
export async function acknowledgeRecovery(id: string, actor: number, reason: string) {
  if (!reason.trim()) throw new DuplicateError("Describe the independent remote-state review.", 400);
  const connection = await pool.connect();
  let locked = false;
  try {
    const result = await connection.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS ok", [`duplicate-operation:${id}`]);
    locked = result.rows[0].ok;
    if (!locked) throw new DuplicateError("Operation worker is still active.");
    const op = await getDocument(id, "operation");
    if (op.status !== "needs_recovery") throw new DuplicateError("Only a stopped operation requiring recovery can be abandoned.");
    await connection.query("BEGIN");
    try {
      op.status = "blocked"; op.updatedAt = now(); op.workerToken = randomUUID();
      op.error = "Merge abandoned after explicit staff remote-state review. No local archive/transfer committed; external changes were not automatically reversed.";
      op.recovery = { actor, reason, at: now(), action: "abandon_after_remote_review" };
      await saveDocument(id, "operation", op, actor, connection);
      await connection.query("DELETE FROM duplicate_resident_locks WHERE operation_id=$1", [id]);
      await connection.query("COMMIT");
      return publicDocument(op);
    } catch (error) { await connection.query("ROLLBACK"); throw error; }
  } finally {
    if (locked) await connection.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [`duplicate-operation:${id}`]);
    connection.release();
  }
}
export function publicDocument(doc: Row): Row {
  const { privatePlan, reviewHash, reviewActor, reviewExpiresAt, idempotencyKey, before, after, remoteSnapshots, workerToken, ...rest } = doc;
  return rest;
}
export async function importBatch(body: Row, actor: number) {
  let csv = body.csv;
  if (body.useSupplied === true) {
    const paths = [resolve(process.cwd(), "attached_assets/duplicate_residents_1790313859778.csv"),
      resolve(process.cwd(), "../../attached_assets/duplicate_residents_1790313859778.csv")];
    for (const path of paths) { try { csv = await readFile(path, "utf8"); break; } catch { /* try packaged source */ } }
    if (typeof csv !== "string") throw new DuplicateError("Supplied CSV is not packaged here; upload the original CSV.", 404);
  }
  if (typeof csv !== "string") throw new DuplicateError("Supply CSV text or useSupplied=true.", 400);
  let groups: CandidateGroup[];
  try { groups = parseCandidateCsv(csv); }
  catch (error) { throw new DuplicateError(error instanceof Error ? error.message : "Invalid candidate CSV.", 400); }
  const doc = { id: randomUUID(), rowCount: groups.reduce((n, g) => n + g.rows.length, 0), groupCount: groups.length,
    groups, source: "csv", createdAt: now() };
  if (body.useSupplied && (doc.rowCount !== 130 || doc.groupCount !== 63)) throw new DuplicateError("Supplied CSV integrity check failed.");
  await saveDocument(doc.id, "batch", doc, actor);
  return batchPublic(doc);
}
export function batchPublic(doc: Row) {
  return { ...doc, source: doc.source ?? "csv", groups: doc.groups.map((g: CandidateGroup) => ({ ...g,
    rows: g.rows.map(r => ({ ...r, source: { first_name: r.source.first_name, last_name: r.source.last_name, address: r.source.address } })) })) };
}

async function snapshot(ids: number[], tx: Queryable = pool): Promise<Record<string, Row[]>> {
  const tables: Record<string, Row[]> = {};
  for (const table of ["residents", ...CHILD_TABLES]) {
    const column = table === "residents" ? "id" : "resident_id";
    const { rows } = await tx.query(`SELECT to_jsonb(t) AS row FROM "${table}" t WHERE "${column}"=ANY($1::int[]) ORDER BY to_jsonb(t)::text`, [ids]);
    tables[table] = rows.map(r => r.row);
  }
  const history = await tx.query(`SELECT to_jsonb(t) AS row FROM activity_logs t
    WHERE (entity_type='resident' AND entity_id=ANY($1::int[]))
      OR (entity_type='credential' AND entity_id=ANY($2::int[]))
      OR (entity_type='vehicle' AND entity_id=ANY($3::int[])) ORDER BY id`,
  [ids, tables.credentials!.map(r => r.id), tables.vehicles!.map(r => r.id)]);
  tables.activity_logs = history.rows.map(r => r.row);
  return tables;
}
function clientFor(site: Row): UnifiSiteClient {
  const token = process.env[site.token_env_key];
  if (!token) throw new Error("Site API token is not configured.");
  return createSiteClient(site.slug, token, site.bridge_host ?? undefined);
}
function requiredCredentials(tables: Record<string, Row[]>) {
  return {
    pins: [...new Set(tables.credentials!.filter(c => c.type === "pin").map(c => c.pin_value).filter(Boolean))] as string[],
    nfc: [...new Set([...tables.credentials!.filter(c => c.type === "nfc").map(c => c.nfc_token),
      ...tables.vehicles!.map(v => v.nfc_card)].filter(Boolean))] as string[],
    plates: [...new Set(tables.vehicles!.map(v => String(v.license_plate ?? "").trim().toUpperCase()).filter(Boolean))],
  };
}
async function remoteEvidence(tables: Record<string, Row[]>, sites: Row[], policies: Row[], allAccounts: Row[], inventoryCache: Map<number, Promise<{ users: UnifiUser[]; policies: any[] }>>) {
  const output: Row[] = []; const privateSites: Row[] = [];
  for (const site of sites) {
    const accounts = tables.resident_unifi_accounts!.filter(a => a.site_id === site.id && a.unifi_user_id)
      .map(a => ({ residentId: a.resident_id, remoteUserId: a.unifi_user_id }));
    const result: Row = { siteId: site.id, name: site.name, accounts, status: "unknown", detail: "" };
    output.push(result);
    try {
      const client = clientFor(site);
      if (!inventoryCache.has(site.id)) inventoryCache.set(site.id, (async () => ({
        users: await client.listUsersStrict(), policies: await client.fetchPoliciesStrict(),
      }))());
      const { users, policies: remotePolicies } = await inventoryCache.get(site.id)!;
      const owners = new Map<string, number[]>();
      for (const a of allAccounts.filter(a => a.site_id === site.id && a.unifi_user_id))
        owners.set(a.unifi_user_id, [...(owners.get(a.unifi_user_id) ?? []), a.resident_id]);
      const mapped = policies.filter(p => tables.resident_access_policies!.some(a => a.policy_id === p.id)).flatMap(p => {
        const matches = remotePolicies.filter(r => r.id === p.unifi_policy_id || r.name.trim().toLowerCase() === p.name.trim().toLowerCase());
        if (matches.length > 1) throw new Error("Ambiguous site policy mapping.");
        return matches;
      });
      // Every configured active gate needs explicit entitlement. Never assume all-access by name.
      if (!mapped.length) throw new Error("No existing local entitlement maps to this gate; staff must resolve entitlement explicitly.");
      if (!accounts.length) throw new Error("No reusable existing per-site account; replacement users are never created by merge.");
      if (new Set(accounts.map(a => a.remoteUserId)).size > 1) throw new Error("Multiple existing accounts on this site require manual console resolution.");
      const account = accounts[0]!;
      const resident = tables.residents!.find(r => r.id === account.residentId)!;
      const existingOwners = owners.get(account.remoteUserId) ?? [];
      // Consolidating duplicate LOCAL references to one remote user is supported
      // only if every owner is inside this corroborated identity group. An owner
      // outside the group remains a hard identity blocker.
      if (existingOwners.length > 1 && existingOwners.every(owner => tables.residents!.some(r => r.id === owner)) &&
        tables.residents!.every(r => sameIdentity(resident, r))) {
        owners.set(account.remoteUserId, [resident.id]);
      }
      const identity = resolveVerificationIdentity({ id: resident.id, email: resident.email }, account.remoteUserId, users, owners, new Map());
      if (identity.status !== "verified") throw new Error(identity.detail);
      const user = await client.getUser(account.remoteUserId);
      if (user.id !== account.remoteUserId) throw new Error("Wrong-user readback.");
      const assigned = await client.getUserAccessPoliciesStrict(user.id);
      // Complete inventories needed to preserve *remote-only* credentials as well as local ones.
      if (!Object.hasOwn(user, "pin_code") || !Array.isArray(user.nfc_cards) || !Array.isArray(user.license_plates))
        throw new Error("Incomplete PIN/NFC/plate inventory; automatic selection and execution blocked.");
      readUserPlateInventory({ code: "SUCCESS", data: user }, user.id);
      if (user.nfc_cards.some(c => typeof c.token !== "string" || !c.token)) throw new Error("Incomplete remote NFC inventory.");
      if (user.touch_pass) throw new Error("Remote mobile-device preservation cannot be verified by the supported contract.");
      if ((user.nfc_cards ?? []).some(n => !tables.credentials!.some(c => c.type === "nfc" && c.nfc_token?.toLowerCase() === n.token?.toLowerCase()) &&
        !tables.vehicles!.some(v => v.nfc_card?.toLowerCase() === n.token?.toLowerCase())))
        throw new Error("Remote-only NFC credential requires explicit local inventory import before a full cross-gate union can be reviewed.");
      const remotePlates = readUserPlateInventory({ code: "SUCCESS", data: user }, user.id);
      if ([...remotePlates.active].some(p => !tables.vehicles!.some(v => v.license_plate?.trim().toUpperCase() === p)))
        throw new Error("Remote-only vehicle plate requires explicit local inventory import before merge.");
      if (user.pin_code?.token && !tables.credentials!.some(c => c.pin_value === user.pin_code?.token))
        throw new Error("Remote PIN is unknown or hashed; cannot verify preservation.");
      const creds = requiredCredentials(tables);
      // A credential owned by a different remote user is not transferable automatically.
      for (const other of users.filter(u => u.id !== user.id)) {
        if (creds.pins.some(p => other.pin_code?.token === p) ||
          creds.nfc.some(n => other.nfc_cards?.some(c => c.token?.toLowerCase() === n.toLowerCase())) ||
          creds.plates.some(p => Array.isArray(other.license_plates) && other.license_plates.some((c: any) => c.credential === p)))
          throw new Error("Required credential is linked to another remote user; ownership transfer is unsupported.");
      }
      result.status = "confirmed";
      result.detail = "Existing account confirmed. Local link will be relinked; remote Resident ID field is not updated (unsupported contract).";
      privateSites.push({ site, remoteUserId: user.id, before: user, beforePolicies: assigned,
        policyIds: [...new Set([...assigned.map(p => p.id), ...mapped.map(p => p.id)])] });
    } catch (error) { result.detail = error instanceof Error ? error.message : "Remote inventory unavailable."; }
  }
  return { output, privateSites };
}

export async function startPreview(batchId: string, body: Row, actor: number) {
  const batch = await getDocument(batchId, "batch");
  for (const [groupId, primaryId] of Object.entries(body.primaryIds ?? {})) {
    const group = batch.groups.find((g: CandidateGroup) => g.group === groupId);
    if (!group?.rows.some((r: Row) => r.id === primaryId)) throw new DuplicateError("Each chosen primary must belong to its imported group.", 400);
  }
  for (const [groupId, value] of Object.entries(body.resolutions ?? {})) {
    const resolution = value as Resolution;
    if (!batch.groups.some((g: CandidateGroup) => g.group === groupId) || !resolution.reason?.trim() ||
      (resolution.retainPrimaryFields ?? []).some(field => !CONTACT_FIELDS.includes(field)))
      throw new DuplicateError("Manual resolution requires an imported group, reason, and valid retained contact fields.", 400);
  }
  const existing = await pool.query(`SELECT payload FROM duplicate_documents WHERE kind='report'
    AND payload->>'batchId'=$1 AND payload->>'status'='planning' ORDER BY created_at DESC LIMIT 1`, [batchId]);
  if (existing.rows.length) {
    const report = await getReportPublic(existing.rows[0].payload.id);
    if (report.status === "planning") return report;
  }
  const worker = await pool.connect();
  const lock = await worker.query("SELECT pg_try_advisory_lock(hashtextextended('duplicate-preview-global',0)) AS ok");
  if (!lock.rows[0].ok) { worker.release(); throw new DuplicateError("Another duplicate inventory scan is active. Wait for it to finish."); }
  const id = randomUUID();
  const doc: Row = { id, batchId, status: "planning", processedGroupCount: 0, createdAt: now(),
    expiresAt: new Date(Date.now() + TTL).toISOString(), fingerprint: "", groups: batch.groups.map((g: CandidateGroup) => ({
      group: g.group, confidence: [...new Set(g.rows.map(r => r.confidence))].join(" / "),
      rows: g.rows.map(r => ({ id: r.id, confidence: r.confidence, source: { first_name: r.source.first_name, last_name: r.source.last_name } })),
      primaryId: null, secondaryIds: g.rows.map(r => r.id), rationale: "Read-only inventory pending.",
      identityConfirmed: false, eligibleHigh: false, conflicts: [], blockers: ["Read-only inventory is still running."],
      moves: [], sites: [], residents: [], disposition: g.disposition,
    })), backup: { status: "not_started", detail: "Wait for the immutable dry-run before creating a backup." } };
  try { await saveDocument(id, "report", doc, actor); }
  catch (error) {
    await worker.query("SELECT pg_advisory_unlock(hashtextextended('duplicate-preview-global',0))");
    worker.release(); throw error;
  }
  void runBackgroundOperation("explicit duplicate read-only preview", async () => {
    await previewBatch(batchId, body, actor, id);
    return true;
  }).then(async ran => {
    if (!ran) throw new Error("Preview did not start because application maintenance or merge recovery is active.");
  }).catch(async () => {
    const failed = await getDocument(id, "report");
    failed.status = "failed"; failed.error = "Read-only preview failed or was prevented by maintenance. No merge was attempted; request a new preview.";
    await saveDocument(id, "report", failed, actor);
  }).finally(async () => {
    await worker.query("SELECT pg_advisory_unlock(hashtextextended('duplicate-preview-global',0))");
    worker.release();
  }).catch(() => undefined);
  return publicDocument(doc);
}

export async function getReportPublic(id: string) {
  const report = await getDocument(id, "report");
  if (report.status === "planning") {
    const connection = await pool.connect();
    try {
      const probe = await connection.query("SELECT pg_try_advisory_lock(hashtextextended('duplicate-preview-global',0)) AS ok");
      if (probe.rows[0].ok) {
        try {
          // The worker's session lock vanished (e.g. restart). Never auto-resume.
          const fresh = await getDocument(id, "report");
          if (fresh.status === "planning") {
            fresh.status = "failed"; fresh.error = "Read-only preview was interrupted. Request a new preview; no automatic scan was started.";
            await saveDocument(id, "report", fresh, 0, connection);
            return publicDocument(fresh);
          }
          return publicDocument(fresh);
        } finally { await connection.query("SELECT pg_advisory_unlock(hashtextextended('duplicate-preview-global',0))"); }
      }
    } finally { connection.release(); }
  }
  if (report.backup?.status === "running") report.backup = await getBackupStatus(id);
  return publicDocument(report);
}

export async function previewBatch(batchId: string, body: Row, actor: number, reportId: string) {
  const batch = await getDocument(batchId, "batch");
  const { rows: sites } = await pool.query("SELECT * FROM unifi_sites WHERE is_active=true ORDER BY id");
  const { rows: policies } = await pool.query("SELECT * FROM access_policies ORDER BY id");
  const { rows: allAccounts } = await pool.query("SELECT resident_id,site_id,unifi_user_id FROM resident_unifi_accounts ORDER BY id");
  const groups: Row[] = []; const plans: Row[] = [];
  const inventoryCache = new Map<number, Promise<{ users: UnifiUser[]; policies: any[] }>>();
  for (const group of batch.groups as CandidateGroup[]) {
    const tables = await snapshot(group.rows.map(r => r.id));
    const { output, privateSites } = await remoteEvidence(tables, sites, policies, allAccounts, inventoryCache);
    const localInventoryComplete = tables.credentials!.every(c => c.type === "pin" ? !!c.pin_value : c.type === "nfc" ? !!c.nfc_token : false) &&
      tables.vehicles!.every(v => typeof v.license_plate === "string" && !!v.license_plate.trim());
    const counts = new Map(tables.residents!.map(r => [r.id, { gates: output.filter(s => s.status === "confirmed" && s.accounts.some((a: Row) => a.residentId === r.id)).length,
      credentials: distinctCredentialCount(r.id, tables, privateSites.filter(s => output.find(o => o.siteId === s.site.id)?.accounts.some((a: Row) => a.residentId === r.id)).map(s => s.before)),
      complete: localInventoryComplete && sites.length > 0 && output.every(s => s.status === "confirmed") }]));
    const requestedPrimary = body.primaryIds?.[group.group];
    if (requestedPrimary !== undefined && !group.rows.some(r => r.id === requestedPrimary)) throw new DuplicateError("Primary must belong to its imported group.", 400);
    const primaryId = requestedPrimary ?? recommendPrimary(tables.residents!, counts);
    const resolution: Resolution | undefined = body.resolutions?.[group.group];
    if (resolution && (!resolution.reason?.trim() || (resolution.retainPrimaryFields ?? []).some(f => !CONTACT_FIELDS.includes(f))))
      throw new DuplicateError("Manual resolution requires a reason and valid contact fields.", 400);
    const planned = planLocal(group, tables, output, primaryId, resolution);
    try { await assertDuplicateCredentialOwnership(pool, group.rows.map(r => r.id)); }
    catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith("LOCAL_CREDENTIAL_COLLISION:")) throw error;
      planned.blockers.push(error.message);
    }
    if (!sites.length) planned.blockers.push("No active gates configured; access cannot be verified.");
    // Controlled sync membership is permanent history. Never transfer or clear
    // it to make a merge possible; the global write barrier excludes active jobs.
    try { await assertDuplicateDistinctIdentity(pool, group.rows.map(r => r.id)); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== "Different-person disposition blocks merge.") throw error;
      planned.blockers.push("NOT_DUPLICATE: a persistent different-person decision exists.");
    }
    // Group membership API is unsupported: preserve existing assignments, never claim new ones.
    if (tables.resident_groups!.length) planned.blockers.push("GROUP_TRANSFER_UNSUPPORTED: group membership write/readback contract is not supported by this firmware.");
    planned.eligibleHigh = planned.eligibleHigh && !planned.blockers.length && requestedPrimary === undefined;
    groups.push(planned); plans.push({ group: group.group, tables, privateSites, resolution });
    const progress = await getDocument(reportId, "report");
    progress.groups = progress.groups.map((g: Row) => g.group === planned.group ? planned : g);
    progress.processedGroupCount = groups.length;
    await saveDocument(reportId, "report", progress, actor);
  }
  const id = reportId;
  const doc = { id, batchId, status: "ready", processedGroupCount: groups.length, createdAt: now(), expiresAt: new Date(Date.now() + TTL).toISOString(),
    fingerprint: fingerprint({ groups, plans }), configurationFingerprint: fingerprint({ sites, policies }), groups, privatePlan: plans,
    backup: { status: "not_started", detail: "Create and verify a private full backup with isolated restore rehearsal before execution." } };
  await saveDocument(id, "report", doc, actor);
  return publicDocument(doc);
}

export async function disposition(batchId: string, body: Row, actor: number) {
  if (!["skip", "not_duplicate", "review"].includes(body.action) || typeof body.reason !== "string" || !body.reason.trim())
    throw new DuplicateError("Action and reason are required.", 400);
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    const row = await tx.query("SELECT payload FROM duplicate_documents WHERE id=$1 AND kind='batch' FOR UPDATE", [batchId]);
    const batch = row.rows[0]?.payload;
    const group = batch?.groups.find((g: CandidateGroup) => g.group === body.group);
    if (!group) throw new DuplicateError("Group not found.", 404);
    const ids = group.rows.map((r: Row) => r.id).sort((a: number, b: number) => a - b);
    if ((await tx.query("SELECT 1 FROM duplicate_resident_locks WHERE resident_id=ANY($1::int[])", [ids])).rows.length)
      throw new DuplicateError("Group has an active merge operation.");
    group.disposition = body.action;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      if (body.action === "not_duplicate")
        await tx.query(`INSERT INTO duplicate_distinct_pairs(resident_low,resident_high,actor_id,reason,batch_id) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(resident_low,resident_high) DO UPDATE SET actor_id=$3,reason=$4,batch_id=$5`, [ids[i], ids[j], actor, body.reason, batchId]);
      if (body.action === "review") await tx.query("DELETE FROM duplicate_distinct_pairs WHERE resident_low=$1 AND resident_high=$2", [ids[i], ids[j]]);
    }
    await saveDocument(batchId, "batch", batch, actor, tx);
    await saveDocument(randomUUID(), "disposition_audit", { batchId, group: body.group, action: body.action, reason: body.reason, actor, at: now() }, actor, tx);
    await tx.query("COMMIT"); return { ok: true };
  } catch (error) { await tx.query("ROLLBACK"); throw error; } finally { tx.release(); }
}
function assertFresh(report: Row) {
  if (report.status !== "ready") throw new DuplicateError("Wait for a successful complete dry-run before reviewing, backing up or executing.");
  if (new Date(report.expiresAt).getTime() <= Date.now()) throw new DuplicateError("Dry-run expired. Generate and review a new report.");
}
export async function reviewReport(id: string, actor: number) {
  const report = await getDocument(id, "report"); assertFresh(report);
  const token = randomUUID();
  report.reviewHash = fingerprint(token); report.reviewActor = actor; report.reviewExpiresAt = report.expiresAt;
  await saveDocument(id, "report", report, actor);
  return { reviewToken: token, expiresAt: report.expiresAt };
}
export async function backupReport(id: string, actor: number) {
  const report = await getDocument(id, "report"); assertFresh(report);
  const connection = await pool.connect();
  const lock = await connection.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS ok", [`duplicate-backup:${id}`]);
  if (!lock.rows[0].ok) { connection.release(); return (await getDocument(id, "report")).backup; }
  try {
    if (report.backup.status === "verified") {
      await connection.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [`duplicate-backup:${id}`]);
      connection.release(); return report.backup;
    }
    report.backup = { status: "running", detail: "Creating private backup and isolated restore rehearsal." };
    await saveDocument(id, "report", report, actor);
  } catch (error) {
    await connection.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [`duplicate-backup:${id}`]);
    connection.release(); throw error;
  }
  void runBackgroundOperation("explicit duplicate backup rehearsal", createVerifiedMergeBackup).then(async verified => {
    if (!verified) throw new Error("Backup was prevented by maintenance or merge recovery.");
    const current = await getDocument(id, "report");
    current.backup = { status: "verified", ...verified, verifiedAt: now() };
    await saveDocument(id, "report", current, actor, connection);
  }).catch(async error => {
    const current = await getDocument(id, "report");
    current.backup = { status: "failed", detail: error instanceof Error ? error.message : "Backup failed." };
    await saveDocument(id, "report", current, actor, connection);
  }).finally(async () => {
    await connection.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [`duplicate-backup:${id}`]);
    connection.release();
  }).catch(() => undefined);
  return report.backup;
}
export async function getBackupStatus(id: string) {
  const report = await getDocument(id, "report");
  if (report.backup.status !== "running") return report.backup;
  const connection = await pool.connect();
  let owned = false;
  try {
    const probe = await connection.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS ok", [`duplicate-backup:${id}`]);
    owned = probe.rows[0].ok;
    const fresh = await getDocument(id, "report");
    if (owned && fresh.backup.status === "running") {
      fresh.backup = { status: "failed", detail: "Backup verification was interrupted. No backup is certified; explicitly retry before any merge." };
      await saveDocument(id, "report", fresh, 0, connection);
    }
    return fresh.backup;
  } finally {
    if (owned) await connection.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [`duplicate-backup:${id}`]);
    connection.release();
  }
}

async function assertUnchanged(report: Row, group: Row, plan: Row, tx: Queryable = pool) {
  const sites = await tx.query("SELECT * FROM unifi_sites WHERE is_active=true ORDER BY id");
  const policies = await tx.query("SELECT * FROM access_policies ORDER BY id");
  if (fingerprint({ sites: sites.rows, policies: policies.rows }) !== report.configurationFingerprint)
    throw new DuplicateError("Gate configuration or required policy definitions changed. Create a new report.");
  const batch = await getDocument(report.batchId, "batch");
  const currentGroup = batch.groups.find((g: Row) => g.group === group.group);
  if (!currentGroup || currentGroup.disposition !== "review" || fingerprint(currentGroup.rows.map((r: Row) => r.id)) !== fingerprint(group.rows.map((r: Row) => r.id)))
    throw new DuplicateError("Group membership or disposition changed; generate a new report.");
  const tables = await snapshot(group.rows.map((r: Row) => r.id), tx);
  await assertDuplicateCredentialOwnership(tx, group.rows.map((r: Row) => r.id));
  if (fingerprint(tables) !== fingerprint(plan.tables)) throw new DuplicateError("Resident or related records changed after preview; generate a new report.");
  if (tables.residents!.some(r => r.archived_at || r.merged_into ||
    r.resident_type === "tenant" && !r.lease_expires_at ||
    r.lease_expires_at && new Date(r.lease_expires_at).getTime() <= Date.now()))
    throw new DuplicateError("A source profile is no longer eligible for access; merging cannot extend or approve its entitlement.");
  await assertDuplicateDistinctIdentity(tx, group.rows.map((r: Row) => r.id));
  for (const target of plan.privateSites) {
    const externalOwner = await tx.query(`SELECT 1 FROM resident_unifi_accounts
      WHERE site_id=$1 AND unifi_user_id=$2 AND NOT(resident_id=ANY($3::int[]))`,
    [target.site.id, target.remoteUserId, group.rows.map((r: Row) => r.id)]);
    if (externalOwner.rows.length) throw new DuplicateError("A remote account now belongs to a profile outside this reviewed group.");
  }
}

export async function executeReport(id: string, body: Row, actor: number) {
  const report = await getDocument(id, "report"); assertFresh(report);
  const blocker = executionBlocker(report, actor, body.reviewToken);
  if (blocker) throw new DuplicateError(blocker);
  if (typeof body.idempotencyKey !== "string" || body.idempotencyKey.length < 8 || body.idempotencyKey.length > 120)
    throw new DuplicateError("Supply an idempotency key (8–120 characters).", 400);
  const groups = report.groups.filter((g: Row) => body.highOnly === true ? g.eligibleHigh : g.group === body.group);
  if (!groups.length) throw new DuplicateError("No eligible reviewed groups selected.");
  const operations = [];
  const queuedIds: string[] = [];
  for (const group of groups) {
    const opId = fingerprint(`${id}:${group.group}:${body.idempotencyKey}`);
    let op: Row;
    const existing = await pool.query("SELECT payload FROM duplicate_documents WHERE id=$1", [opId]);
    if (existing.rows.length) { operations.push(publicDocument(existing.rows[0].payload)); continue; }
    op = { id: opId, reportId: id, group: group.group, status: "queued", phase: "preflight", error: null,
      backupReference: report.backup.reference, remoteOutcomes: [], createdAt: now(), updatedAt: now(), actor };
    if (group.blockers.length || group.conflicts.length) { op.status = "blocked"; op.error = [...group.blockers, ...group.conflicts].join(" "); }
    const inserted = await pool.query(`INSERT INTO duplicate_documents(id,kind,actor_id,payload)
      VALUES($1,'operation',$2,$3) ON CONFLICT(id) DO NOTHING RETURNING id`, [opId, actor, JSON.stringify(op)]);
    if (!inserted.rows.length) { operations.push(publicDocument(await getDocument(opId, "operation"))); continue; }
    if (op.status !== "blocked") queuedIds.push(opId);
    operations.push(publicDocument(op));
  }
  // Explicitly requested work only; no automatic restart or deployment replay.
  // Individual failures are durably captured and do not stop independent groups.
  void (async () => {
    for (const opId of queuedIds) {
      try { await runOperation(opId, actor); }
      catch {
        // Only the lock-probing reader may classify interruption. A failed old
        // worker must never overwrite the status of a newer fenced retry.
        await getOperation(opId).catch(() => undefined);
      }
    }
  })().catch(() => undefined);
  return { operations };
}

/** A retry is explicit. No startup worker, cron or build ever starts a merge. */
export async function runOperation(id: string, actor: number) {
  let op = await getDocument(id, "operation");
  const worker = await pool.connect();
  const lock = await worker.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS ok", [`duplicate-operation:${id}`]);
  if (!lock.rows[0].ok) { worker.release(); return publicDocument(await getDocument(id, "operation")); }
  let releaseBarrier: DuplicateBarrierRelease | undefined;
  const workerToken = randomUUID();
  const saveOp = async (tx: Queryable = pool) => {
    await worker.query("SELECT 1"); // lost worker session must not keep writing
    if (releaseBarrier) await releaseBarrier.assertHeld();
    const saved = await tx.query(`UPDATE duplicate_documents SET payload=$1,updated_at=now()
      WHERE id=$2 AND payload->>'workerToken'=$3 RETURNING id`, [JSON.stringify(op), id, workerToken]);
    if (!saved.rows.length) throw new Error("Operation worker was fenced by a newer recovery attempt.");
  };
  try {
    op = await getDocument(id, "operation");
    if (op.status === "completed" || op.status === "blocked") return publicDocument(op);
    op.workerToken = workerToken;
    op.attempts ??= [];
    op.attempts.push({ actor, startedAt: now() });
    await saveDocument(id, "operation", op, actor, worker);
    releaseBarrier = await acquireDuplicateWriteBarrier(true);
    const report = await getDocument(op.reportId, "report");
    const group = report.groups.find((g: Row) => g.group === op.group);
    const plan = report.privatePlan.find((p: Row) => p.group === op.group);
    if (!group || !plan || report.backup.status !== "verified") throw new DuplicateError("Operation plan or verified backup is unavailable.");
    if (!op.remoteOutcomes.length) assertFresh(report);
    const ids: number[] = group.rows.map((r: Row) => r.id).sort((a: number, b: number) => a - b);
    await worker.query("BEGIN");
    try {
      await worker.query("SELECT id FROM residents WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE", [ids]);
      for (const residentId of ids) {
        await worker.query("INSERT INTO duplicate_resident_locks(resident_id,operation_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [residentId, id]);
        const owned = await worker.query("SELECT operation_id FROM duplicate_resident_locks WHERE resident_id=$1", [residentId]);
        if (owned.rows[0].operation_id !== id) throw new DuplicateError("Overlapping merge already owns a resident.");
      }
      await assertUnchanged(report, group, plan, worker);
      await worker.query("COMMIT");
    } catch (error) { await worker.query("ROLLBACK"); throw error; }
    op.status = "running"; op.phase = "remote"; op.error = null; op.updatedAt = now();
    await saveOp();
    const credentials = requiredCredentials(plan.tables);
    if (!op.remoteOutcomes.length) {
      // Reject stale evidence across ALL sites before modifying the first one.
      for (const target of plan.privateSites) {
        const client = clientFor(target.site);
        if (fingerprint(await client.getUser(target.remoteUserId)) !== fingerprint(target.before) ||
          fingerprint(await client.getUserAccessPoliciesStrict(target.remoteUserId)) !== fingerprint(target.beforePolicies))
          throw new Error("Remote evidence changed since the reviewed dry-run. No new remote writes were attempted.");
      }
    }
    if (op.remoteOutcomes.length) {
      // Check ALL sites before retrying any untouched target. Attempted sites
      // must already read back correctly: no uncertain write is replayed.
      for (const target of plan.privateSites) {
        const client = clientFor(target.site);
        if (op.remoteOutcomes.some((r: Row) => r.siteId === target.site.id)) {
          await applyMergeRemoteTarget(client, target, credentials, false, async () => { throw new Error("Recovery must be read-only."); });
        } else if (fingerprint(await client.getUser(target.remoteUserId)) !== fingerprint(target.before) ||
          fingerprint(await client.getUserAccessPoliciesStrict(target.remoteUserId)) !== fingerprint(target.beforePolicies)) {
          throw new Error("Unattempted site's evidence changed while recovering. No write was replayed.");
        }
      }
    }
    for (const target of plan.privateSites) {
      if (plan.tables.residents.some((r: Row) => r.lease_expires_at && new Date(r.lease_expires_at).getTime() <= Date.now()))
        throw new Error("Lease expired during the merge. No further gate update is authorized.");
      const client = clientFor(target.site); const uid = target.remoteUserId;
      let outcome = op.remoteOutcomes.find((r: Row) => r.siteId === target.site.id);
      if (!outcome) { outcome = { siteId: target.site.id, remoteUserId: uid, status: "pending", detail: "Remote snapshot durably recorded before writes." }; op.remoteOutcomes.push(outcome); }
      await saveOp();
      try {
        const remoteAfter = await applyMergeRemoteTarget(client, target, credentials, outcome.status === "pending" && !op.remoteStarted, async (step, phase) => {
          if (plan.tables.residents.some((r: Row) => r.lease_expires_at && new Date(r.lease_expires_at).getTime() <= Date.now()))
            throw new Error("Lease expired; no further credential write is authorized.");
          op.remoteStarted = true;
          op.remoteSteps ??= [];
          op.remoteSteps.push({ siteId: target.site.id, step, phase, at: now() });
          await saveOp();
        });
        op.remoteSnapshots ??= [];
        op.remoteSnapshots = op.remoteSnapshots.filter((s: Row) => s.siteId !== target.site.id);
        op.remoteSnapshots.push({ siteId: target.site.id, at: now(), ...remoteAfter });
        outcome.status = "confirmed"; outcome.detail = "Existing user, full supported credentials and every required site policy read back. Local link only; no remote Resident ID rewrite.";
        op.remoteStarted = false;
        await saveOp();
      } catch (error) {
        outcome.status = "failed"; outcome.detail = error instanceof Error ? error.message : "Remote verification failed.";
        await saveOp();
        // Capture best-effort post-failure evidence, never treat it as a
        // compensation or as confirmation. An unavailable read stays explicit.
        op.remoteSnapshots ??= [];
        try {
          const observed = await client.getUser(uid);
          const observedPolicies = await client.getUserAccessPoliciesStrict(uid);
          op.remoteSnapshots.push({ siteId: target.site.id, at: now(), status: "partial_failure_observation",
            user: observed, policies: observedPolicies });
        } catch {
          op.remoteSnapshots.push({ siteId: target.site.id, at: now(), status: "unavailable_after_failure" });
        }
        await saveOp();
        throw error;
      }
    }
    if (!plan.privateSites.length || op.remoteOutcomes.some((r: Row) => r.status !== "confirmed")) throw new Error("Not every required gate is confirmed.");
    op.phase = "local_commit"; await saveOp();
    await worker.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    try {
      // Same site fence as full-sync allocation, always before resident rows.
      for (const siteId of [...new Set<number>(plan.privateSites.map((target: Row) => Number(target.site.id)))].sort((a, b) => a - b)) {
        await worker.query("SELECT pg_advisory_xact_lock(1937337955, $1)", [siteId]);
      }
      await worker.query("SELECT id FROM residents WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE", [ids]);
      await assertUnchanged(report, group, plan, worker);
      await transferDuplicateLocalRows(worker, { id, actor, primary: group.primaryId, ids,
        tables: plan.tables, targets: plan.privateSites, fieldFills: group.fieldFills });
      op.before = plan.tables; op.after = await snapshot(ids, worker);
      op.status = "completed"; op.phase = "done"; op.updatedAt = now();
      await saveOp(worker);
      await worker.query("DELETE FROM duplicate_resident_locks WHERE operation_id=$1", [id]);
      await worker.query("COMMIT");
    } catch (error) { await worker.query("ROLLBACK"); throw error; }
  } catch (error) {
    // COMMIT's network acknowledgement can be lost after PostgreSQL committed.
    // The operation status is written in the SAME transaction as the transfers,
    // so a locked reread is the authority, not the client exception.
    const durable = await pool.query("SELECT payload FROM duplicate_documents WHERE id=$1 FOR UPDATE", [id]);
    if (durable.rows[0]?.payload.status === "completed") {
      op = durable.rows[0].payload;
      return publicDocument(op);
    }
    if (durable.rows[0]?.payload.workerToken !== workerToken) return publicDocument(durable.rows[0].payload);
    op.status = op.phase === "preflight" ? "blocked" : "needs_recovery";
    op.error = `${error instanceof Error ? error.message : "Merge failed."} Local transfer/archive not committed. External writes are not rolled back; uncertain compensation is not attempted.`;
    op.updatedAt = now(); await saveOp();
    if (op.status === "blocked") await pool.query("DELETE FROM duplicate_resident_locks WHERE operation_id=$1", [id]);
  } finally {
    if (releaseBarrier) await releaseBarrier().catch(() => undefined);
    await worker.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [`duplicate-operation:${id}`]).catch(() => undefined);
    worker.release();
  }
  return publicDocument(op);
}