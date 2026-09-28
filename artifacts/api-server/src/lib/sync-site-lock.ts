import { DatabaseClient } from "@workspace/db";

/** Dedicated session avoids a pool of waiting lock holders starving mapping
 * writes. Namespace differs from the bulk job/merge operation lock.
 */
export async function withSyncSiteLock<T>(
  siteId: number,
  operation: (assertHeld: () => Promise<void>) => Promise<T>,
  createSession: () => InstanceType<typeof DatabaseClient> = () =>
    new DatabaseClient({ connectionString: process.env.DATABASE_URL }),
): Promise<T> {
  const session = createSession();
  let lost = false;
  let locked = false;
  session.on("error", () => { lost = true; });
  session.on("end", () => { lost = true; });
  const assertHeld = async () => {
    if (lost || !locked) throw new Error("IDENTITY_REVIEW_REQUIRED: Site allocation lock connection was lost; sync stopped.");
    try {
      await session.query("SELECT 1");
    } catch (error) {
      // A failed health check (including a client-side timeout) is not proof
      // that the lock still belongs to this session. Never resume this job.
      lost = true;
      throw error;
    }
    if (lost) throw new Error("IDENTITY_REVIEW_REQUIRED: Site allocation lock connection was lost; sync stopped.");
  };
  try {
    await session.connect();
    await session.query("SELECT pg_advisory_lock(1937337955, $1)", [siteId]);
    locked = true;
    return await operation(assertHeld);
  } finally {
    if (locked && !lost) await session.query("SELECT pg_advisory_unlock(1937337955, $1)", [siteId]).catch(() => undefined);
    await session.end().catch(() => undefined);
  }
}