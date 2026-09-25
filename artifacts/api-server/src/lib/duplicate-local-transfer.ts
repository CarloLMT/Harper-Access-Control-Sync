import type { pool } from "@workspace/db";
import { CONTACT_FIELDS, type Row } from "./duplicate-planner";

/** Caller owns the SERIALIZABLE transaction, resident locks and remote readback gate. */
export async function transferDuplicateLocalRows(
  tx: Pick<typeof pool, "query">,
  input: { id: string; actor: number; primary: number; ids: number[]; tables: Row; targets: Row[]; fieldFills: Row },
) {
  const { id, actor, primary, ids, tables, targets, fieldFills } = input;
  const secondaries = ids.filter(v => v !== primary);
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