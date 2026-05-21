import {
  db,
  residentsTable,
  vehiclesTable,
  credentialsTable,
  residentAccessPoliciesTable,
  residentGroupsTable,
  residentUnifiAccountsTable,
  activityLogsTable,
} from "@workspace/db";
import { sql, inArray, eq } from "drizzle-orm";
import { logger } from "./logger";

/**
 * One-time idempotent cleanup of duplicate resident rows created when
 * UniFi-import ghosts were inserted alongside existing resisync records,
 * plus deduplication of resident_access_policies.
 *
 * Safe to leave in permanently — exits immediately when nothing to do.
 */
export async function cleanupDuplicatesOnce(): Promise<void> {
  const GHOST_IDS = [193, 195, 196, 197, 198, 199, 200, 201, 202, 203, 205, 206, 210];

  // Keeper → ghost (for vehicle / group reassignment before deleting the ghost)
  const KEEPER_MAP: Array<[number, number]> = [
    [130, 197], // Eduardo Torres (info@faceautomations)
    [131, 198], // Eduardo Torres (eduardo@ectautomations)
    [122, 210], // Adam Unknown
    [125, 195], // Charles Tran
    [127, 196], // Cs Unknown
    [128, 202], // Live Mobile Tech
    [134, 200], // Harperspreservepalmetto Unknown
    [135, 201], // Jack Seitzinger
    [136, 203], // Paul Wisdom / Manager Unknown
    [138, 205], // Toni Vincent
    [139, 206], // Debbie Pilcher / Yayaintexas Unknown
    [190, 199], // Greater Houston Pools
    [192, 193], // Becky Deltenre
  ];

  // --- Check 1: any ghost residents still present? ---
  const ghosts = await db
    .select({ id: residentsTable.id })
    .from(residentsTable)
    .where(inArray(residentsTable.id, GHOST_IDS));

  // --- Check 2: any duplicate (resident_id, policy_id) pairs? ---
  const [{ dupPairs }] = await db
    .select({ dupPairs: sql<number>`count(*)::int` })
    .from(
      db
        .select({ residentId: residentAccessPoliciesTable.residentId, policyId: residentAccessPoliciesTable.policyId })
        .from(residentAccessPoliciesTable)
        .groupBy(residentAccessPoliciesTable.residentId, residentAccessPoliciesTable.policyId)
        .having(sql`count(*) > 1`)
        .as("dups")
    );

  if (ghosts.length === 0 && dupPairs === 0) {
    logger.info("cleanup-duplicates: already clean — nothing to do");
    return;
  }

  logger.info({ ghostCount: ghosts.length, dupPolicyPairs: dupPairs }, "cleanup-duplicates: starting");

  await db.transaction(async (tx) => {
    // 1. Reassign vehicles from ghosts to their keepers
    for (const [keepId, delId] of KEEPER_MAP) {
      await tx
        .update(vehiclesTable)
        .set({ residentId: keepId })
        .where(eq(vehiclesTable.residentId, delId));
    }

    // 2. Copy any resident_group memberships the ghost had that the keeper lacks
    for (const [keepId, delId] of KEEPER_MAP) {
      await tx.execute(sql`
        INSERT INTO resident_groups (resident_id, group_id)
        SELECT ${keepId}, group_id FROM resident_groups WHERE resident_id = ${delId}
        ON CONFLICT DO NOTHING
      `);
    }

    // 3. Delete all rows that reference ghost residents
    await tx
      .delete(residentUnifiAccountsTable)
      .where(inArray(residentUnifiAccountsTable.residentId, GHOST_IDS));

    await tx
      .delete(residentAccessPoliciesTable)
      .where(inArray(residentAccessPoliciesTable.residentId, GHOST_IDS));

    await tx
      .delete(credentialsTable)
      .where(inArray(credentialsTable.residentId, GHOST_IDS));

    await tx
      .delete(residentGroupsTable)
      .where(inArray(residentGroupsTable.residentId, GHOST_IDS));

    await tx
      .delete(activityLogsTable)
      .where(inArray(activityLogsTable.entityId, GHOST_IDS));

    // 4. Delete the ghost resident rows themselves
    await tx
      .delete(residentsTable)
      .where(inArray(residentsTable.id, GHOST_IDS));

    // 5. Deduplicate resident_access_policies — keep lowest id per (resident_id, policy_id)
    await tx.execute(sql`
      DELETE FROM resident_access_policies
      WHERE id NOT IN (
        SELECT MIN(id)
        FROM resident_access_policies
        GROUP BY resident_id, policy_id
      )
    `);
  });

  const [{ residents }] = await db.select({ residents: sql<number>`count(*)::int` }).from(residentsTable);
  const [{ policies }] = await db.select({ policies: sql<number>`count(*)::int` }).from(residentAccessPoliciesTable);

  logger.info({ residents, policies }, "cleanup-duplicates: complete");
}
