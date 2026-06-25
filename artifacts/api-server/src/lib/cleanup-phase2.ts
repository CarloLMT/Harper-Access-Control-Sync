import {
  db,
  residentsTable,
  vehiclesTable,
  credentialsTable,
  residentAccessPoliciesTable,
  residentGroupsTable,
  residentUnifiAccountsTable,
} from "@workspace/db";
import { sql, inArray, and, isNotNull, ne } from "drizzle-orm";
import { logger } from "./logger";

/**
 * One-time idempotent cleanup of duplicate resident records from two sources:
 *
 *  Phase 1 — same-person pairs: self-registered record duplicating an
 *   existing import. Child rows (vehicles, credentials, policies, groups,
 *   UniFi accounts) are re-pointed to the keeper before the duplicate is
 *   deleted via CASCADE.
 *
 *  Phase 2 — household secondary email sharing: two real people registered
 *   with the same email address. The secondary's email is cleared so each
 *   person can get their own independent UniFi account on the next sync.
 *   Shared UniFi account rows are removed so re-sync creates fresh accounts.
 *
 * Safe to leave in permanently — exits immediately when nothing to do.
 */

// [keepId, deleteId] — keep the lower/original import, delete the duplicate
const MERGE_PAIRS: Array<[keepId: number, deleteId: number]> = [
  [2288, 2289], // Abraham Hernandez
  [249,  1681], // Angela Castillo
  [427,  2062], // Baby Irma Salanguit
  [244,  2057], // Brian Schulz
  [274,  1900], // Cadyn Cross
  [273,  1899], // Carlee Cross
  [314,  384],  // Julia Moss
  [1214, 1293], // Efran Taylor (1/2)
  [1214, 1308], // Efran Taylor (2/2)
  [224,  2036], // Rajyalaxmi Gattu
  [866,  1880], // George McQueston
  [226,  1812], // Grant Wisenbaker
  [250,  1682], // Jorge Castillo
  [875,  2135], // Jorge Reyes
  [309,  1946], // Jose Nava (orphaned UniFi ID fb90d445 needs manual UniFi dashboard removal)
  [378,  2123], // Kateryna Knych
  [246,  2058], // Kristi Schulz
  [225,  1811], // Leslie Wisenbaker
  [2053, 2054], // Lila F
  [242,  349],  // Rhonda Litton
  [311,  1947], // Liza Molero
  [217,  2306], // Marci Chadwell (orphaned UniFi ID 9adad386 needs manual UniFi dashboard removal)
  [222,  1729], // Matt Meyer
  [428,  2210], // Mindy Lara
  [437,  2118], // Scott Mackey
  [376,  2124], // Stanislav Knych
  [367,  2028], // Shantella Williams
  [223,  2035], // Venkateshwarlu Gattu
  [215,  2468], // Kayla Riley
  [986,  1580], // Jing Guo
  [1033, 2000], // Donald Shrum
  [1012, 1780], // Latorrance Patton
  [874,  2134], // Lyda Gala
  [1053, 1782], // Kristi/Amy Trlicek
  [1429, 1471], // Shiran Garcia
  [1011, 1779], // Shaneria Patton
  [679,  2166], // Britten Westover (same-person; 2167 Tyler becomes household secondary)
  [301,  2346], // Jonathan Zmolik (same-person; 2347 Brooke becomes household secondary)
  [2203, 2211], // Mohammad Othman (keep first registration)
  [2204, 2212], // Salda Othman (keep first registration; 2204 becomes household secondary)
  [1988, 1939], // Morakinyo Akinsiku (keep separate-UniFi-account pair)
  [1989, 1940], // Olamide Akinsiku (keep separate-UniFi-account pair; 1989 becomes household secondary)
  // Additional same-person pairs found in shared-UniFi-ID audit (all share one UniFi account)
  [243,  352],  // Lee Holbrook (email typo: sbcglobal.NET vs sbcglobal.ne)
  [313,  973],  // Brandi Dunker (email variant: brandidunker vs brandidunker1)
  [461,  838],  // Venkateswarlu Chiluveru (email typos: venki.chelu vs CENKI.CHILU)
  [509,  517],  // Nathan Shuttleworth (email typo: nateshut7 vs natehut7)
  [797,  1673], // Kristopher Fletcher (1673 self-reg with wife's email; deleting 1673 makes 1674 Desiree's email unique — do NOT blank 1674)
  [824,  1597], // Tom Woodby (same email, case diff; 1597 self-reg)
  [1523, 2059], // Mariluz Urdaneta (same email maricurdaneta@gmail.com; name spelling diff)
];

const DELETE_IDS = MERGE_PAIRS.map(([, d]) => d);

// Household secondaries: these are real distinct people who share an email
// with their household primary. Their email is cleared so they each get their
// own UniFi account on re-sync. Nobody is deleted here.
const SECONDARY_IDS = [
  1869, 2399, 1522, 1546, 2214, 1638, 1943, 1790, 2167, 1752,
  1857, 2096, 2403, 1224,       2257, 1979, 2068, 1929, 1963,
  // ^^^^ 1674 (Desiree Fletcher) intentionally omitted — her email desilashaun@gmail.com
  // becomes unique once ID 1673 (Kristopher's self-reg) is deleted in MERGE_PAIRS above
  1651, 1903, 2266, 1850, 2155, 1562, 1863, 1832, 1711, 2347,
  2094, 1989, 1847, 2427, 2047, 1924, 2374, 1626, 1642, 2447,
  2204, 2271, 1576, 2395, 2264, 2467, 2336, 2323, 1754, 2208,
  1630, 1685,
  2481, // Felicia Raven (household secondary of 2480 Ricky; both self-reg 2026-06-24)
  2495, // Bennie Ford (household secondary of 2494 Yolonda Bryant-Ford; both self-reg 2026-06-25)
];

export async function cleanupDuplicatesPhase2(): Promise<void> {
  // ── Idempotency checks ──────────────────────────────────────────────────
  const existingDups = await db
    .select({ id: residentsTable.id })
    .from(residentsTable)
    .where(inArray(residentsTable.id, DELETE_IDS));

  const secondariesWithEmail = await db
    .select({ id: residentsTable.id })
    .from(residentsTable)
    .where(
      and(
        inArray(residentsTable.id, SECONDARY_IDS),
        isNotNull(residentsTable.email),
        ne(residentsTable.email, ""),
      ),
    );

  const phase1Needed = existingDups.length > 0;
  const phase2Needed = secondariesWithEmail.length > 0;

  if (!phase1Needed && !phase2Needed) {
    logger.info("cleanup-phase2: already clean — nothing to do");
    return;
  }

  logger.info(
    { dupCount: existingDups.length, householdEmailCount: secondariesWithEmail.length },
    "cleanup-phase2: starting",
  );

  await db.transaction(async (tx) => {
    // ── Phase 1: same-person merges ────────────────────────────────────
    if (phase1Needed) {
      for (const [keepId, deleteId] of MERGE_PAIRS) {
        // Re-point unique vehicles (skip plates already on keeper)
        await tx.execute(sql`
          UPDATE vehicles SET resident_id = ${keepId}
          WHERE resident_id = ${deleteId}
            AND upper(license_plate) NOT IN (
              SELECT upper(license_plate) FROM vehicles WHERE resident_id = ${keepId}
            )
        `);

        // Re-point unique credentials (skip same type+value already on keeper)
        await tx.execute(sql`
          UPDATE credentials SET resident_id = ${keepId}
          WHERE resident_id = ${deleteId}
            AND NOT EXISTS (
              SELECT 1 FROM credentials existing
              WHERE existing.resident_id = ${keepId}
                AND existing.type = credentials.type
                AND (
                  (credentials.pin_value IS NOT NULL AND existing.pin_value = credentials.pin_value)
                  OR (credentials.nfc_token IS NOT NULL AND existing.nfc_token = credentials.nfc_token)
                )
            )
        `);

        // Transfer access policies not already on keeper
        await tx.execute(sql`
          INSERT INTO resident_access_policies (resident_id, policy_id, assigned_at)
          SELECT ${keepId}, policy_id, assigned_at
          FROM resident_access_policies
          WHERE resident_id = ${deleteId}
            AND policy_id NOT IN (
              SELECT policy_id FROM resident_access_policies WHERE resident_id = ${keepId}
            )
        `);

        // Transfer group memberships
        await tx.execute(sql`
          INSERT INTO resident_groups (resident_id, group_id)
          SELECT ${keepId}, group_id FROM resident_groups
          WHERE resident_id = ${deleteId}
          ON CONFLICT DO NOTHING
        `);

        // Transfer UniFi accounts for sites not already on keeper
        await tx.execute(sql`
          INSERT INTO resident_unifi_accounts
            (resident_id, site_id, unifi_user_id, sync_status, sync_error, synced_at, touch_pass_sent_at)
          SELECT ${keepId}, site_id, unifi_user_id, sync_status, sync_error, synced_at, touch_pass_sent_at
          FROM resident_unifi_accounts
          WHERE resident_id = ${deleteId}
            AND site_id NOT IN (
              SELECT site_id FROM resident_unifi_accounts WHERE resident_id = ${keepId}
            )
          ON CONFLICT DO NOTHING
        `);

        // Delete the duplicate — CASCADE removes any remaining child rows
        await tx.execute(sql`DELETE FROM residents WHERE id = ${deleteId}`);
      }

      logger.info({ merged: MERGE_PAIRS.length }, "cleanup-phase2: phase 1 merges complete");
    }

    // ── Phase 2: household email blanking ─────────────────────────────
    if (phase2Needed) {
      // IDs embedded directly — all are hardcoded integers, no injection risk
      const secList = SECONDARY_IDS.join(", ");

      // Remove unifi account rows where the secondary shares a unifi_user_id
      // with a non-secondary resident. Those accounts belong to the primary;
      // removing them forces a fresh account to be created for the secondary
      // on the next sync.
      await tx.execute(sql.raw(`
        DELETE FROM resident_unifi_accounts rua
        WHERE rua.resident_id IN (${secList})
          AND rua.unifi_user_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM resident_unifi_accounts other
            WHERE other.unifi_user_id = rua.unifi_user_id
              AND other.resident_id NOT IN (${secList})
              AND other.resident_id != rua.resident_id
          )
      `));

      // Clear unifi_user_id from resident rows that still share the value
      // with a primary (so re-sync creates a new account rather than
      // attempting to update the primary's UniFi user)
      await tx.execute(sql.raw(`
        UPDATE residents r
        SET unifi_user_id = NULL,
            sync_status   = 'not_synced',
            sync_error    = NULL
        WHERE r.id IN (${secList})
          AND r.unifi_user_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM residents other
            WHERE other.unifi_user_id = r.unifi_user_id
              AND other.id != r.id
              AND other.id NOT IN (${secList})
          )
      `));

      // For secondaries that already have their own distinct UniFi account,
      // mark pending so the corrected (blank) email propagates to UniFi
      await tx.execute(sql.raw(`
        UPDATE residents
        SET sync_status = 'pending'
        WHERE id IN (${secList})
          AND sync_status NOT IN ('not_synced', 'pending')
          AND unifi_user_id IS NOT NULL
      `));

      // Blank email for all secondaries that still carry one
      await tx.execute(sql.raw(`
        UPDATE residents
        SET email = NULL
        WHERE id IN (${secList})
          AND email IS NOT NULL
          AND email != ''
      `));

      logger.info({ cleared: secondariesWithEmail.length }, "cleanup-phase2: phase 2 household emails cleared");
    }
  });

  const [{ residents }] = await db
    .select({ residents: sql<number>`count(*)::int` })
    .from(residentsTable);

  logger.info({ residents }, "cleanup-phase2: complete");
}
