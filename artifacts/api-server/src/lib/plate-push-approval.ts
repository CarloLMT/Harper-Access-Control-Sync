import type { pool } from "@workspace/db";
export type PlateApproval = { version: 1; keys: string[]; snapshot: string; expires: number };

export function matchesPlateApproval(approval: PlateApproval | undefined, keys: string[], now = Date.now()): boolean {
  return !!approval && approval.version === 1 && Number.isFinite(approval.expires) && approval.expires > now
    && JSON.stringify(approval.keys) === JSON.stringify(keys);
}

/** Caller owns the transaction that also saves the initial run intent. */
export async function consumePlateApproval(tx: Pick<typeof pool, "query">, token: string, actor: number, approval: PlateApproval) {
  const consumed = await tx.query(`DELETE FROM duplicate_documents WHERE id=$1 AND kind='plate_preview'
    AND actor_id=$2 AND payload=$3::jsonb AND payload->>'version'='1'
    AND (payload->>'expires')::bigint > (extract(epoch FROM clock_timestamp())*1000)
    RETURNING id`, [token, actor, JSON.stringify(approval)]);
  if (!consumed.rows.length) throw new Error("Preview is missing, expired, changed, or already consumed");
}