import { eq, isNull, sql } from "drizzle-orm";
import { residentsTable, vehiclesTable } from "@workspace/db";

/**
 * Removes whitespace and hyphens from a license plate so UniFi LPR receives
 * the compact value emitted by the camera. Also converts a Texas state prefix
 * mistakenly included in the plate field.
 *
 * Only a delimited prefix is recognized. A valid plate such as "TXC8487" is
 * intentionally left unchanged; "TX-C8487" and "TX C8487" are normalized.
 */
export function removeVehiclePlateFormatting(rawLicensePlate: string): string {
  return rawLicensePlate.replace(/[\s-]+/g, "");
}

export function normalizeVehiclePlate(
  rawLicensePlate: string,
): { licensePlate: string; normalizedTexasPrefix: boolean } {
  const upperPlate = rawLicensePlate.trim().toUpperCase();
  const texasPrefix = upperPlate.match(/^TX(?:\s*-\s*|\s+)(.+)$/i);
  const plateWithoutTexasPrefix = texasPrefix?.[1]?.trim() || upperPlate;

  return {
    licensePlate: removeVehiclePlateFormatting(plateWithoutTexasPrefix),
    normalizedTexasPrefix: Boolean(texasPrefix?.[1]?.trim()),
  };
}

export interface VehiclePlateConflict {
  vehicleId: number;
  residentId: number;
  residentName: string;
  storedPlate: string;
}

export class VehiclePlateConflictError extends Error {
  readonly code = "VEHICLE_PLATE_CONFLICT";

  constructor(
    readonly normalizedPlate: string,
    readonly conflicts: VehiclePlateConflict[],
  ) {
    super(
      `License plate ${normalizedPlate} is already assigned to ${conflicts[0]?.residentName ?? "another active resident"}.`,
    );
    this.name = "VehiclePlateConflictError";
  }
}

type VehiclePlateExecutor = Pick<typeof import("@workspace/db").db, "execute" | "select">;

export async function lockVehiclePlate(
  executor: Pick<VehiclePlateExecutor, "execute">,
  normalizedPlate: string,
): Promise<void> {
  await executor.execute(sql`select pg_advisory_xact_lock(hashtextextended(${normalizedPlate}, 0))`);
}

/**
 * Serializes all writes for a compact plate, then checks active resident
 * profiles while holding that transaction-scoped lock.
 */
export async function findVehiclePlateConflicts(
  executor: VehiclePlateExecutor,
  normalizedPlate: string,
  excludeVehicleId?: number,
): Promise<VehiclePlateConflict[]> {
  await lockVehiclePlate(executor, normalizedPlate);

  const rows = await executor
    .select({
      vehicleId: vehiclesTable.id,
      residentId: residentsTable.id,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      storedPlate: vehiclesTable.licensePlate,
    })
    .from(vehiclesTable)
    .innerJoin(residentsTable, eq(vehiclesTable.residentId, residentsTable.id))
    .where(isNull(residentsTable.archivedAt));

  return rows
    .filter((row) => row.vehicleId !== excludeVehicleId)
    .filter((row) => normalizeVehiclePlate(row.storedPlate).licensePlate === normalizedPlate)
    .map((row) => ({
      vehicleId: row.vehicleId,
      residentId: row.residentId,
      residentName: `${row.firstName} ${row.lastName}`.trim(),
      storedPlate: row.storedPlate,
    }));
}

export async function assertVehiclePlateAvailable(
  executor: VehiclePlateExecutor,
  normalizedPlate: string,
  excludeVehicleId?: number,
): Promise<void> {
  const conflicts = await findVehiclePlateConflicts(executor, normalizedPlate, excludeVehicleId);
  if (conflicts.length > 0) {
    throw new VehiclePlateConflictError(normalizedPlate, conflicts);
  }
}

export function vehiclePlateConflictResponse(error: VehiclePlateConflictError) {
  return {
    code: error.code,
    error: error.message,
    normalizedPlate: error.normalizedPlate,
    conflicts: error.conflicts,
  };
}

export function redactedVehiclePlateConflictResponse() {
  return {
    code: "VEHICLE_PLATE_CONFLICT",
    error: "That license plate is already assigned to another active resident.",
  };
}
