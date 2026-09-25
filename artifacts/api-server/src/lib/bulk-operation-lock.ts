import { DatabaseClient } from "@workspace/db";

// Shared across plate-only and full-sync jobs, including different API workers.
export type BulkOperationRelease = (() => Promise<void>) & { assertHeld: () => Promise<void> };
export async function acquireBulkOperationLock(): Promise<BulkOperationRelease> {
  const client = new DatabaseClient({ connectionString: process.env.DATABASE_URL });
  let lost = false;
  client.on("error", () => { lost = true; });
  await client.connect();
  try {
    const result = await client.query(
      "SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS ok", ["resident-bulk-sync-or-plate-only-v1"],
    );
    if (!result.rows[0]?.ok) throw new Error("A full sync or plate-only job is already running");
    return Object.assign(async () => { await client.end(); }, {
      assertHeld: async () => {
        if (lost) throw new Error("Bulk operation lock connection was lost; job must stop");
        await client.query("SELECT 1");
      },
    });
  } catch (error) { await client.end(); throw error; }
}