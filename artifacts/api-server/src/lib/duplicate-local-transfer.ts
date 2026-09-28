import type { pool } from "@workspace/db";
import { CONTACT_FIELDS, type Row } from "./duplicate-planner";

/** Only the reviewed merge's verified remote targets may change reservation
 * ownership. Keep source journal PKs/fingerprints as immutable provenance:
 * two source profiles may already have a journal for the same site.
 */
export async function transferDuplicateSyncReservations(
  tx: Pick<typeof pool, "query">,
  primary: number,
  ids: number[],
  targets: Row[],
) {
  const siteIds = [...new Set(targets.map(t => Number(t.site.id)))].sort((a, b) => a - b);
  const targetFor = (siteId: number) => targets.find(t => Number(t.site.id) === siteId);
  const review = () => { throw new Error("IDENTITY_REVIEW_REQUIRED: Merge reservations conflict with the verified console targets; review creation history before completing this merge."); };
  if (targets.length !== siteIds.length || !ids.includes(primary)) review();
  for (const siteId of siteIds) await tx.query("SELECT pg_advisory_xact_lock(1937337955, $1)", [siteId]);
  const provenance = await tx.query(`WITH RECURSIVE merged_sources AS (
    SELECT id FROM residents WHERE id=ANY($1::int[])
    UNION SELECT r.id FROM residents r JOIN merged_sources source ON r.merged_into=source.id
      WHERE r.archived_at IS NOT NULL
    ) SELECT id FROM merged_sources`, [ids]);
  const provenanceIds = new Set<number>(provenance.rows.map(row => row.id));
  const claims = await tx.query("SELECT * FROM sync_account_claims WHERE resident_id=ANY($1::int[]) OR site_id=ANY($2::int[]) FOR UPDATE", [ids, siteIds]);
  const attempts = await tx.query("SELECT * FROM sync_creation_attempts WHERE resident_id=ANY($1::int[]) OR site_id=ANY($2::int[]) FOR UPDATE", [ids, siteIds]);
  for (const row of [...claims.rows, ...attempts.rows]) {
    const target = targetFor(row.site_id);
    if (provenanceIds.has(row.resident_id)) {
      // Unknown/no-ID attempts cannot be safely reassigned even by a merge:
      // the reviewed target does not prove where that earlier POST went.
      if (!target || !row.unifi_user_id || row.unifi_user_id !== target.remoteUserId) review();
    } else if (target && row.unifi_user_id === target.remoteUserId) review();
  }
  const links = await tx.query("SELECT resident_id,site_id,unifi_user_id FROM resident_unifi_accounts WHERE site_id=ANY($1::int[]) FOR UPDATE", [siteIds]);
  for (const row of links.rows) {
    if (row.unifi_user_id === targetFor(row.site_id)?.remoteUserId && !ids.includes(row.resident_id)) review();
  }
  const remoteIds = targets.map(t => t.remoteUserId);
  const legacy = await tx.query("SELECT id,unifi_user_id FROM residents WHERE id=ANY($1::int[]) OR unifi_user_id=ANY($2::text[]) FOR UPDATE", [ids, remoteIds]);
  for (const row of legacy.rows) if (row.unifi_user_id) {
    if (!ids.includes(row.id) || !remoteIds.includes(row.unifi_user_id)) review();
  }
  for (const target of targets) {
    await tx.query(`INSERT INTO sync_account_claims(site_id,unifi_user_id,resident_id)
      VALUES($1,$2,$3) ON CONFLICT(site_id,unifi_user_id) DO UPDATE SET resident_id=EXCLUDED.resident_id`,
    [target.site.id, target.remoteUserId, primary]);
  }
  // Verified readback settles only known-ID attempts. Never move/delete their
  // original resident IDs or fingerprints; archive tombstones remain durable.
  await tx.query(`UPDATE sync_creation_attempts SET state='confirmed',updated_at=now()
    WHERE resident_id=ANY($1::int[])`, [ids]);
  await tx.query("UPDATE residents SET unifi_user_id=NULL WHERE id=ANY($1::int[]) AND id<>$2", [ids, primary]);
}

/** Caller owns the SERIALIZABLE transaction, resident locks and remote readback gate. */
export async function transferDuplicateLocalRows(
  tx: Pick<typeof pool, "query">,
  input: { id: string; actor: number; primary: number; ids: number[]; tables: Row; targets: Row[]; fieldFills: Row },
) {
  const { id, actor, primary, ids, tables, targets, fieldFills } = input;
  const secondaries = ids.filter(v => v !== primary);
  await transferDuplicateSyncReservations(tx, primary, ids, targets);
  for (const table of ["credentials", "vehicles", "resident_access_policies", "tickets", "tenant_registrations"])
    await tx.query(`UPDATE "${table}" SET resident_id=$1 WHERE resident_id=ANY($2::int[])`, [primary, secondaries]);
  await tx.query(`INSERT INTO resident_groups(resident_id,group_id) SELECT $1,group_id FROM resident_groups WHERE resident_id=ANY($2::int[]) ON CONFLICT DO NOTHING`, [primary, secondaries]);
  for (const target of targets) {
    const existing = await tx.query("SELECT id FROM resident_unifi_accounts WHERE resident_id=$1 AND site_id=$2", [primary, target.site.id]);
    if (!existing.rows.length) {
      await tx.query(`UPDATE resident_unifi_accounts SET resident_id=$1,sync_status='synced',sync_error=NULL,synced_at=now()
        WHERE id=(SELECT id FROM resident_unifi_accounts WHERE resident_id=ANY($2::int[]) AND site_id=$3 AND unifi_user_id=$4 ORDER BY id LIMIT 1)`,
      [primary, secondaries, target.site.id, target.remoteUserId]);
    } else await tx.query("UPDATE resident_unifi_accounts SET unifi_user_id=$1,sync_status='synced',sync_error=NULL,synced_at=now() WHERE id=$2", [target.remoteUserId, existing.rows[0].id]);
    await tx.query(`UPDATE resident_unifi_accounts SET unifi_user_id=NULL,sync_status='not_synced',
      sync_error='Account link transferred by reviewed duplicate merge; see merge provenance'
      WHERE resident_id=ANY($1::int[]) AND site_id=$2`, [secondaries, target.site.id]);
  }
  for (const field of CONTACT_FIELDS) if (fieldFills[field] != null)
    await tx.query(`UPDATE residents SET "${field}"=$1 WHERE id=$2 AND ("${field}" IS NULL OR trim("${field}")='')`, [fieldFills[field], primary]);
  await tx.query("UPDATE residents SET archived_at=now(),merged_into=$1,sync_status='not_synced',updated_at=now() WHERE id=ANY($2::int[])", [primary, secondaries]);
  await tx.query("UPDATE residents SET sync_status='synced',sync_error=NULL,synced_at=now(),has_pending_changes=false,updated_at=now() WHERE id=$1", [primary]);
  for (const source of tables.residents) {
    await tx.query(`INSERT INTO activity_logs(entity_type,entity_id,entity_name,action,status,message,performed_by)
      VALUES('resident',$1,$2,$3,'success',$4,$5)`, [source.id, `${source.first_name} ${source.last_name}`,
      source.id === primary ? "updated" : "archived",
      `Reviewed duplicate merge ${id}; retained primary resident ${primary}. Remote readback confirmed before local commit.`,
      `staff:${actor}`]);
  }
}