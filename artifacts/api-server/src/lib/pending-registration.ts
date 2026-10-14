import { sql } from "drizzle-orm";
import { residentsTable } from "@workspace/db";

/**
 * selfRegistered is provenance, not review state. Successful site history
 * survives later repair failures and site retirement. A user ID is not success.
 * residents.syncedAt cannot be used: failed attempts also write that timestamp.
 */
export function pendingRegistrationCondition() {
  return sql<boolean>`(
    ${residentsTable.selfRegistered} = true
    and ${residentsTable.archivedAt} is null
    and ${residentsTable.mergedInto} is null
    and ${residentsTable.syncStatus} in ('not_synced', 'pending', 'error')
    and not exists (
      select 1 from resident_unifi_accounts registration_account
      where registration_account.resident_id = ${residentsTable.id}
        and (registration_account.sync_status = 'synced' or registration_account.synced_at is not null)
    )
  )`;
}
