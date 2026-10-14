import assert from "node:assert/strict";
import test, { after } from "node:test";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { pendingRegistrationCondition } from "./pending-registration";

after(() => pool.end());

test("registration list, count and detail predicate agree on synthetic rows without changing any data", async () => {
  // CTEs shadow the real tables: a single read-only SELECT evaluates the actual
  // SQL predicate against synthetic fixtures, never production/resident data.
  const result = await db.execute(sql`
    with residents (id, self_registered, archived_at, merged_into, sync_status) as (
      values
        (1, true, null::timestamptz, null::int, 'not_synced'),
        (2, true, null, null, 'pending'),
        (3, true, null, null, 'error'),
        (4, true, null, null, 'error'),
        (5, true, null, null, 'error'),
        (6, true, null, null, 'synced'),
        (7, false, null, null, 'error'),
        (8, true, now(), null, 'error'),
        (9, true, null, 1, 'error'),
        (10, true, null, null, 'error'),
        (11, true, null, null, 'pending'),
        (12, true, null, null, 'not_synced')
    ), resident_unifi_accounts (resident_id, sync_status, synced_at) as (
      values
        (3, 'error', null::timestamptz),
        (4, 'error', null),
        (4, 'synced', null),
        (5, 'error', now()),
        (10, 'pending', null),
        (11, 'error', now()),
        (12, 'not_synced', now())
    ), classified as (
      select id, ${pendingRegistrationCondition()} as pending from residents
    )
    select id, pending, (select count(*)::int from classified where pending) as queue_count
    from classified order by id
  `);
  const rows = result.rows as { id: number; pending: boolean; queue_count: number }[];
  assert.deepEqual(rows.filter((row) => row.pending).map((row) => row.id), [1, 2, 3, 10]);
  assert.ok(rows.every((row) => row.queue_count === 4));
  // No active-site join: retirement and a later failure do not reopen registration.
  assert.equal(rows.find((row) => row.id === 5)?.pending, false);
  assert.equal(rows.find((row) => row.id === 10)?.pending, true, "pending account allocation is not a successful sync");
});
