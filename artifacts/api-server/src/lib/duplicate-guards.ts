import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

type Executor = Pick<typeof db, "execute">;
export async function areResidentsNotDuplicates(tx: Executor, a: number, b: number): Promise<boolean> {
  const result = await tx.execute(sql`SELECT 1 FROM duplicate_distinct_pairs
    WHERE resident_low=${Math.min(a, b)} AND resident_high=${Math.max(a, b)}`);
  return result.rows.length > 0;
}

/** All resident/child mutation and remote sync paths must consult this guard. */
export async function assertResidentNotMergeLocked(tx: Executor, residentId: number): Promise<void> {
  const result = await tx.execute(sql`SELECT 1 FROM duplicate_resident_locks WHERE resident_id=${residentId}`);
  if (result.rows.length) throw new Error("Resident is locked by a reviewed duplicate merge; resolve that operation first.");
}