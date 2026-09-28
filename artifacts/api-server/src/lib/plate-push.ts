import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, pool, residentsTable, vehiclesTable, unifiSitesTable, residentUnifiAccountsTable,
  duplicateResidentLocksTable, activityLogsTable } from "@workspace/db";
import { plateResidentCohort } from "./plate-priority-manifest";
import { normalizeVehiclePlate } from "./vehicle-plate-normalization";
import { EAST_GATE_SLUG, WEST_GATE_SLUG } from "./east-gate-catch-up";
import { acquireBulkOperationLock } from "./bulk-operation-lock";
import { acquireDuplicateWriteBarrier } from "./duplicate-write-barrier";
import { createSiteClient, type UnifiSiteClient } from "./unifi";
import { readUserPlateInventory } from "./unifi-license-plates";
import { nameKey, reconcilePlateMembership, selectedPlateKeys, summarizePlateRun, plateBlockers, platePreviewSelection, plateSchemaUnavailable, type PlateRow, type PlateRun } from "./plate-push-safety";
import { logger } from "./logger";
import { consumePlateApproval, matchesPlateApproval, type PlateApproval } from "./plate-push-approval";

const targets = plateResidentCohort.flatMap(r => (["East", "West"] as const).map(siteLabel => ({
  ...r, siteLabel, rowKey: `${siteLabel.toLowerCase()}:${r.residentId}`,
})));
const knownKeys = new Set(targets.map(r => r.rowKey));
const auditName = "Plate-only priority run";
const cancelAuditName = "Plate-only cancellation request";
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const siteSlugs = { East: EAST_GATE_SLUG, West: WEST_GATE_SLUG };
// These configured NVRs run the Access developer service via their gate bridge.
// This is NOT the Protect recognition API. Unknown sites are never adapted by guessing.
const supportedSlugs = new Set([EAST_GATE_SLUG, WEST_GATE_SLUG]);
export const manifestSummary = Object.freeze({ requested: plateResidentCohort.length, verified: plateResidentCohort.length, unresolved: 0, referenceRows: 4142 });

export async function loadPlateRows() {
  try { return await loadPlateRowsWithGuards(); }
  catch (error) {
    if (plateSchemaUnavailable(error)) throw new Error("Plate Push safety schema is not available in this database. Publish the current application and apply its managed database schema changes before retrying. No plate push is permitted until merge guards are available.");
    throw error;
  }
}
async function loadPlateRowsWithGuards() {
  const [residents, vehicles, sites, accounts, locks] = await Promise.all([
    db.select({ id: residentsTable.id, firstName: residentsTable.firstName, lastName: residentsTable.lastName,
      createdAt: sql<string>`to_char(${residentsTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
      archivedAt: residentsTable.archivedAt, mergedInto: residentsTable.mergedInto }).from(residentsTable),
    db.select({ residentId: vehiclesTable.residentId, licensePlate: vehiclesTable.licensePlate }).from(vehiclesTable),
    db.select().from(unifiSitesTable),
    db.select({ residentId: residentUnifiAccountsTable.residentId, siteId: residentUnifiAccountsTable.siteId,
      unifiUserId: residentUnifiAccountsTable.unifiUserId }).from(residentUnifiAccountsTable),
    db.select({ residentId: duplicateResidentLocksTable.residentId }).from(duplicateResidentLocksTable),
  ]);
  const residentMap = new Map(residents.map(r => [r.id, r]));
  const plates = new Map<number, string[]>();
  const owners = new Map<string, Set<number>>();
  for (const v of vehicles) {
    const plate = normalizeVehiclePlate(v.licensePlate).licensePlate;
    plates.set(v.residentId, [...(plates.get(v.residentId) ?? []), plate]);
    const set = owners.get(plate) ?? new Set<number>(); set.add(v.residentId); owners.set(plate, set);
  }
  const names = new Map<string, number>();
  for (const r of residents.filter(r => !r.archivedAt)) {
    const key = nameKey(`${r.firstName} ${r.lastName}`); names.set(key, (names.get(key) ?? 0) + 1);
  }
  const membership = reconcilePlateMembership(plateResidentCohort, residents);
  const matchedIds = new Set(membership.matchedIds);
  const rows: PlateRow[] = targets.filter(ref => matchedIds.has(ref.residentId)).map(ref => {
    const r = residentMap.get(ref.residentId)!;
    const currentName = r ? `${r.firstName} ${r.lastName}`.trim() : null;
    const site = sites.find(s => s.slug === siteSlugs[ref.siteLabel]);
    const mappings = accounts.filter(a => a.residentId === ref.residentId && a.siteId === site?.id);
    const mappedUserId = mappings.length === 1 ? mappings[0].unifiUserId : null;
    const currentPlates = [...new Set(plates.get(ref.residentId) ?? [])].sort();
    const blockedReasons = plateBlockers({
      residentPresent: !!r, archived: !!(r?.archivedAt || r?.mergedInto), siteActive: !!site?.isActive,
      supported: !!site && supportedSlugs.has(site.slug) && !!site.bridgeHost,
      authenticated: !!site && !!process.env[site.tokenEnvKey], mappedUserId, mappingCount: mappings.length,
      sharedAccount: !!mappedUserId && accounts.some(a => a.siteId === site?.id && a.unifiUserId === mappedUserId && a.residentId !== ref.residentId),
      duplicateName: !!currentName && (names.get(nameKey(currentName)) ?? 0) > 1,
      mergeLocked: locks.some(l => l.residentId === ref.residentId), currentPlates,
      sharedPlate: currentPlates.some(p => (owners.get(p)?.size ?? 0) > 1),
    });
    return { rowKey: ref.rowKey, residentId: ref.residentId, siteLabel: ref.siteLabel, currentName, currentPlates, archived: !!(r?.archivedAt || r?.mergedInto),
      siteId: site?.id ?? null, siteSlug: site?.slug ?? null, siteName: site?.name ?? null, mappedUserId,
      eligible: blockedReasons.length === 0, blockedReasons };
  });
  // Configuration is part of approval, but secrets and connection details never leave this module.
  return { rows, sites, cohort: { ...manifestSummary, matched: membership.matchedIds.length,
    missing: membership.missing, mismatched: membership.mismatched }, snapshot: fingerprint({ rows, sites: sites.map(s => ({
    id: s.id, slug: s.slug, host: s.host, port: s.port, bridgeHost: s.bridgeHost,
    active: s.isActive, tokenEnvKey: s.tokenEnvKey,
  })) }) };
}

export async function previewPlatePush(input: unknown, actor: number) {
  const keys = selectedPlateKeys(input, knownKeys);
  const loaded = await loadPlateRows();
  const rows = keys.map(k => loaded.rows.find(r => r.rowKey === k));
  if (rows.some(r => !r)) throw new Error("Select residents present in this database with verified cohort identity");
  const presentRows = rows as PlateRow[];
  const previewToken = randomUUID();
  const expires = Date.now() + 10 * 60_000;
  const selection = platePreviewSelection(presentRows);
  // Existing protected document store: approvals survive autoscaling/restarts.
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`plate-previews:${actor}`]);
    await tx.query(`DELETE FROM duplicate_documents WHERE kind='plate_preview'
      AND (payload->>'expires')::bigint <= (extract(epoch FROM clock_timestamp())*1000)`);
    const count = await tx.query("SELECT count(*)::int AS n FROM duplicate_documents WHERE kind='plate_preview' AND actor_id=$1", [actor]);
    if (count.rows[0].n >= 100) throw new Error("Too many pending previews; wait for an existing preview to expire");
    await tx.query(`INSERT INTO duplicate_documents(id,kind,actor_id,payload) VALUES($1,'plate_preview',$2,$3)`,
      [previewToken, actor, JSON.stringify({ version: 1, keys: selection.executableKeys, snapshot: loaded.snapshot, expires })]);
    await tx.query("COMMIT");
  } catch (error) { await tx.query("ROLLBACK"); throw error; }
  finally { tx.release(); }
  return { previewToken, expiresAt: new Date(expires).toISOString(), ...selection };
}

async function saveRun(run: PlateRun, actor: string, auditId?: number): Promise<number> {
  const values = { entityType: "vehicle" as const, entityId: 0, entityName: auditName,
    action: "updated" as const, status: "info" as const, performedBy: actor, message: JSON.stringify(run) };
  const [saved] = auditId
    ? await db.update(activityLogsTable).set(values).where(eq(activityLogsTable.id, auditId)).returning({ id: activityLogsTable.id })
    : await db.insert(activityLogsTable).values(values).returning({ id: activityLogsTable.id });
  if (!saved) throw new Error("Plate-only audit checkpoint could not be saved");
  return saved.id;
}

// Only these three plate-scoped capabilities are passed to the worker.
export type PlateClient = Pick<UnifiSiteClient, "getUserStrict" | "listUsersStrict" | "assignLicensePlates">;
export async function pushPlateRow(
  row: PlateRow, client: PlateClient, result: PlateRun["results"][number],
  beforeWrite: () => Promise<void>,
): Promise<void> {
  if (!row.eligible || !row.mappedUserId || !row.currentName) throw new Error("Row is not eligible");
  const uid = row.mappedUserId;
  const user = await client.getUserStrict(uid);
  if (!user || user.id !== uid || nameKey(`${user.first_name} ${user.last_name}`) !== nameKey(row.currentName))
    throw new Error("Existing remote account identity does not match current database resident");
  if (user.employee_number && user.employee_number !== String(row.residentId))
    throw new Error("Remote resident identifier conflicts with current database resident");
  if (user.status && !["ACTIVE", "active"].includes(user.status)) throw new Error("Remote account is not active");
  // Only omission on this exact verified user permits additive first-plate
  // attempts. This is never completeness evidence; final readback is strict.
  const before = Object.hasOwn(user, "license_plates")
    ? readUserPlateInventory({ code: "SUCCESS", data: user }, uid)
    : { active: new Set<string>(), inactive: new Set<string>() };
  result.alreadyPresent = row.currentPlates.filter(p => before.active.has(p)).length;
  const missing = row.currentPlates.filter(p => !before.active.has(p));
  if (!missing.length) return;
  if (missing.some(p => before.inactive.has(p))) throw new Error("Expected plate is inactive; manual review required");
  // Full strict inventory, not cached/partial search, is required for cross-user ownership.
  const inventory = await client.listUsersStrict();
  for (const other of inventory) {
    if (other.id === uid) continue;
    // An omitted collection is not proof of ownership absence.
    const otherPlates = readUserPlateInventory({ code: "SUCCESS", data: other }, other.id);
    if (missing.some(p => otherPlates.active.has(p) || otherPlates.inactive.has(p)))
      throw new Error("Expected plate belongs to another remote account; no credentials were moved");
  }
  for (const plate of missing) {
    await beforeWrite();
    const identity = await client.getUserStrict(uid);
    if (identity.id !== uid || nameKey(`${identity.first_name} ${identity.last_name}`) !== nameKey(row.currentName)
      || (identity.employee_number && identity.employee_number !== String(row.residentId))
      || (identity.status && !["ACTIVE", "active"].includes(identity.status)))
      throw new Error("Remote identity changed before plate assignment");
    try {
      await client.assignLicensePlates(uid, [plate]);
    } catch {
      // Settle possibly completed writes through readback, never blindly replay.
    }
    const after = readUserPlateInventory({ code: "SUCCESS", data: await client.getUserStrict(uid) }, uid);
    if (!after.active.has(plate)) throw new Error("Plate assignment unconfirmed by same-user active readback");
    result.added++;
  }
  const after = readUserPlateInventory({ code: "SUCCESS", data: await client.getUserStrict(uid) }, uid);
  if (!row.currentPlates.every(p => after.active.has(p)) || ![...before.active].every(p => after.active.has(p)))
    throw new Error("Final readback did not confirm all expected and pre-existing plates");
}

export async function startPlatePush(input: unknown, token: unknown, actorId: number, actor: string) {
  const keys = selectedPlateKeys(input, knownKeys);
  const documents = typeof token === "string"
    ? await pool.query("SELECT payload FROM duplicate_documents WHERE id=$1 AND kind='plate_preview' AND actor_id=$2", [token, actorId])
    : { rows: [] };
  const approval = documents.rows[0]?.payload as PlateApproval | undefined;
  if (!approval || !matchesPlateApproval(approval, keys)) throw new Error("Preview is missing, expired, or does not match this selection");
  const releaseBulk = await acquireBulkOperationLock();
  let releaseBarrier: Awaited<ReturnType<typeof acquireDuplicateWriteBarrier>> | undefined;
  let launched = false;
  try {
    releaseBarrier = await acquireDuplicateWriteBarrier(true);
    const loaded = await loadPlateRows();
    if (loaded.snapshot !== approval.snapshot) throw new Error("Database or gate configuration changed since preview; preview again");
    const rows = keys.map(k => loaded.rows.find(r => r.rowKey === k)!);
    if (rows.some(r => !r?.eligible)) throw new Error("Selection includes missing or blocked residents; select only ready residents");
    const pairs = new Set<string>();
    for (const row of rows) {
      const pair = `${row.residentId}:${row.siteId}`;
      if (pairs.has(pair)) throw new Error("Selection repeats a resident/site target");
      pairs.add(pair);
    }
    const run: PlateRun = { id: randomUUID(), status: "running", startedAt: new Date().toISOString(),
      finishedAt: null, total: rows.length, completed: 0, added: 0, alreadyPresent: 0, failed: 0, cancelRequested: false,
      results: rows.map(r => ({ rowKey: r.rowKey, residentId: r.residentId, siteLabel: r.siteLabel,
        status: "pending", added: 0, alreadyPresent: 0, error: null })) };
    // Consume approval and record intent atomically. Neither another worker nor
    // a replay after a crash may reuse an already accepted authorization.
    const tx = await pool.connect();
    let auditId: number;
    try {
      await tx.query("BEGIN");
      await consumePlateApproval(tx, token as string, actorId, approval);
      const saved = await tx.query(`INSERT INTO activity_logs(entity_type,entity_id,entity_name,action,status,performed_by,message)
        VALUES('vehicle',0,$1,'updated','info',$2,$3) RETURNING id`, [auditName, actor, JSON.stringify(run)]);
      auditId = saved.rows[0].id;
      await tx.query("COMMIT");
    } catch (error) { await tx.query("ROLLBACK"); throw error; }
    finally { tx.release(); }
    const barrier = releaseBarrier;
    launched = true;
    void (async () => {
      try {
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i], result = run.results[i];
          await refreshCancellation(run);
          if (run.cancelRequested) { result.status = "cancelled"; continue; }
          result.status = "running";
          await saveRun(run, actor, auditId); // durable intent before any controller call
          try {
            const check = async () => {
              await refreshCancellation(run);
              if (run.cancelRequested) throw new Error("Cancelled before next plate write");
              await barrier.assertHeld();
              await releaseBulk.assertHeld();
              const current = await loadPlateRows();
              if (current.snapshot !== approval.snapshot) throw new Error("Database state changed during run; new preview required");
              await saveRun(run, actor, auditId);
            };
            await check();
            const site = loaded.sites.find(s => s.id === row.siteId)!;
            const client = createSiteClient(site.slug, process.env[site.tokenEnvKey]!, site.bridgeHost!);
            await pushPlateRow(row, client, result, check);
            result.status = "succeeded";
          } catch (error) {
            result.status = "failed";
            // Never persist raw controller errors, responses, tokens, or unrelated credentials.
            result.error = error instanceof Error && /^(Existing remote|Remote |Expected plate|Plate assignment|Final readback|Database state|Cancelled|Cannot verify license plates)/.test(error.message)
              ? error.message : "Plate-only operation could not be safely verified; review account and gate availability";
          }
          summarizePlateRun(run);
          await saveRun(run, actor, auditId);
        }
        run.status = run.cancelRequested ? "cancelled" : run.failed ? "failed" : "completed";
      } catch {
        run.status = "interrupted";
        run.results.filter(r => ["pending", "running"].includes(r.status)).forEach(r => {
          r.status = "failed"; r.error = "Run interrupted; inspect remote state and obtain a fresh preview before retry";
        });
      } finally {
        run.finishedAt = new Date().toISOString(); summarizePlateRun(run);
        try { await saveRun(run, actor, auditId); }
        catch { logger.error({ runId: run.id }, "Plate-only final audit failed; prior durable intent requires review"); }
        await barrier(); await releaseBulk();
      }
    })();
    return { run };
  } finally {
    if (!launched) { if (releaseBarrier) await releaseBarrier(); await releaseBulk(); }
  }
}

export async function plateProgress() {
  const logs = await db.select({ id: activityLogsTable.id, performedBy: activityLogsTable.performedBy, message: activityLogsTable.message }).from(activityLogsTable)
    .where(and(eq(activityLogsTable.entityName, auditName), eq(activityLogsTable.entityId, 0)))
    .orderBy(desc(activityLogsTable.id)).limit(20);
  const history = logs.map(log => JSON.parse(log.message!) as PlateRun);
  let release: Awaited<ReturnType<typeof acquireBulkOperationLock>> | undefined;
  if (history.some(run => run.status === "running")) {
    try { release = await acquireBulkOperationLock(); }
    catch { /* Busy or unavailable is never proof of an interrupted worker. */ }
  }
  try {
    for (const [index, run] of history.entries()) {
      await refreshCancellation(run);
      if (run.status !== "running" || !release) continue;
      // Re-read while holding the fence: the worker may have completed between
      // our first read and lock acquisition. Never overwrite a terminal record.
      const [latest] = await db.select({ message: activityLogsTable.message }).from(activityLogsTable)
        .where(eq(activityLogsTable.id, logs[index].id));
      Object.assign(run, JSON.parse(latest.message!) as PlateRun);
      if (run.status !== "running") continue;
      await refreshCancellation(run);
      run.status = "interrupted";
      run.finishedAt = new Date().toISOString();
      for (const result of run.results.filter(r => r.status === "running" || r.status === "pending")) {
        result.status = "failed";
        result.error = "Worker interrupted; outcome unknown. A fresh preview and readback are required before any retry";
      }
      summarizePlateRun(run);
      await saveRun(run, logs[index].performedBy ?? "system", logs[index].id);
    }
  } finally { if (release) await release(); }
  return { run: history[0] ?? null, history };
}
async function refreshCancellation(run: PlateRun): Promise<void> {
  const [cancel] = await db.select({ id: activityLogsTable.id }).from(activityLogsTable)
    .where(and(eq(activityLogsTable.entityName, cancelAuditName), eq(activityLogsTable.message, run.id))).limit(1);
  if (cancel) run.cancelRequested = true;
}
export async function cancelPlatePush(actor: string) {
  const { run } = await plateProgress();
  if (!run || run.status !== "running") throw new Error("No plate-only job is running");
  await db.insert(activityLogsTable).values({ entityType: "vehicle", entityId: 0, entityName: cancelAuditName,
    action: "updated", status: "info", performedBy: actor, message: run.id });
  run.cancelRequested = true;
  return { run };
}