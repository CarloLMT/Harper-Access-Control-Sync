import { eq, inArray } from "drizzle-orm";
import { db, residentsTable, vehiclesTable } from "@workspace/db";
import { normalizeVehiclePlate } from "./vehicle-plate-normalization";
import { logger } from "./logger";
import { logActivity } from "./activity";

/**
 * Normalize stored plate formatting without changing ownership.
 *
 * This is intentionally safe for historical collisions: every matching row
 * keeps its resident and vehicle id, and the sync circuit breaker continues to
 * prevent duplicate ownership from reaching UniFi.
 */
export async function normalizeVehiclePlatesOnce(): Promise<void> {
  const rows = await db
    .select({
      vehicleId: vehiclesTable.id,
      residentId: vehiclesTable.residentId,
      residentType: residentsTable.residentType,
      archivedAt: residentsTable.archivedAt,
      licensePlate: vehiclesTable.licensePlate,
    })
    .from(vehiclesTable)
    .innerJoin(residentsTable, eq(vehiclesTable.residentId, residentsTable.id));

  const candidates = rows
    .map((row) => ({
      ...row,
      normalizedPlate: normalizeVehiclePlate(row.licensePlate).licensePlate,
    }))
    .filter((row) => row.normalizedPlate.length > 0 && row.normalizedPlate !== row.licensePlate);

  if (candidates.length === 0) {
    logger.info("normalize-vehicle-plates: already clean — nothing to do");
    return;
  }

  const residentIdsToSync = [...new Set(
    candidates
      .filter((row) => row.archivedAt === null && row.residentType !== "tenant")
      .map((row) => row.residentId),
  )];

  await db.transaction(async (tx) => {
    for (const candidate of candidates) {
      await tx
        .update(vehiclesTable)
        .set({ licensePlate: candidate.normalizedPlate })
        .where(eq(vehiclesTable.id, candidate.vehicleId));
    }

    if (residentIdsToSync.length > 0) {
      await tx
        .update(residentsTable)
        .set({ syncStatus: "pending", syncError: null })
        .where(inArray(residentsTable.id, residentIdsToSync));
    }
  });

  await Promise.all(
    candidates.map((candidate) =>
      logActivity(
        "vehicle",
        candidate.vehicleId,
        candidate.normalizedPlate,
        "updated",
        "success",
        `Normalized license plate formatting: ${candidate.licensePlate} → ${candidate.normalizedPlate}`,
        "System cleanup",
      ),
    ),
  );

  logger.info(
    { corrected: candidates.length, residentIdsToSync },
    "normalize-vehicle-plates: stored formatting normalized",
  );
}