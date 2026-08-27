import { Router, type IRouter } from "express";
import { eq, and, or, isNull, ne, inArray } from "drizzle-orm";
import { db, vehiclesTable, residentsTable } from "@workspace/db";
import {
  ListResidentVehiclesParams,
  CreateVehicleParams,
  CreateVehicleBody,
  UpdateVehicleParams,
  UpdateVehicleBody,
  DeleteVehicleParams,
} from "@workspace/api-zod";
import { logActivity } from "../lib/activity";
import {
  normalizeVehiclePlate,
  removeVehiclePlateFormatting,
} from "../lib/vehicle-plate-normalization";

const router: IRouter = Router();

async function findTexasPrefixCandidates() {
  const rows = await db
    .select({
      vehicleId: vehiclesTable.id,
      residentId: residentsTable.id,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      residentType: residentsTable.residentType,
      archivedAt: residentsTable.archivedAt,
      licensePlate: vehiclesTable.licensePlate,
    })
    .from(vehiclesTable)
    .innerJoin(residentsTable, eq(vehiclesTable.residentId, residentsTable.id));

  return rows
    .map((row) => {
      const normalized = normalizeVehiclePlate(row.licensePlate);
      return { ...row, normalized };
    })
    .filter((row) => row.normalized.normalizedTexasPrefix);
}

async function findPlateSpacingCleanup() {
  const rows = await db
    .select({
      vehicleId: vehiclesTable.id,
      residentId: residentsTable.id,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      residentType: residentsTable.residentType,
      archivedAt: residentsTable.archivedAt,
      licensePlate: vehiclesTable.licensePlate,
      address: residentsTable.address,
      unitNumber: residentsTable.unitNumber,
    })
    .from(vehiclesTable)
    .innerJoin(residentsTable, eq(vehiclesTable.residentId, residentsTable.id));

  const candidates = rows
    .map((row) => ({
      ...row,
      correctedPlate: removeVehiclePlateFormatting(row.licensePlate),
    }))
    .filter((row) => row.correctedPlate.length > 0 && row.correctedPlate !== row.licensePlate);

  const rowsByCompactPlate = new Map<string, typeof rows>();
  for (const row of rows) {
    const compactPlate = removeVehiclePlateFormatting(row.licensePlate).toUpperCase();
    const group = rowsByCompactPlate.get(compactPlate) ?? [];
    group.push(row);
    rowsByCompactPlate.set(compactPlate, group);
  }

  const candidateIds = new Set(candidates.map((candidate) => candidate.vehicleId));
  const collisions = [...rowsByCompactPlate.entries()]
    .filter(([, group]) => group.length > 1 && group.some((row) => candidateIds.has(row.vehicleId)))
    .map(([compactPlate, group]) => ({
      compactPlate,
      vehicles: group,
    }));
  const conflictingSpacedVehicleIds = new Set(
    collisions.flatMap((collision) =>
      collision.vehicles
        .filter((vehicle) => candidateIds.has(vehicle.vehicleId))
        .map((vehicle) => vehicle.vehicleId),
    ),
  );

  return {
    candidates,
    collisions,
    conflictingSpacedVehicleCount: conflictingSpacedVehicleIds.size,
  };
}

router.get("/vehicles/texas-prefix-cleanup", async (_req, res): Promise<void> => {
  const candidates = await findTexasPrefixCandidates();
  res.json({
    count: candidates.length,
    vehicles: candidates.map((candidate) => ({
      vehicleId: candidate.vehicleId,
      residentId: candidate.residentId,
      residentName: `${candidate.firstName} ${candidate.lastName}`,
      originalPlate: candidate.licensePlate,
      correctedPlate: candidate.normalized.licensePlate,
      canSync: candidate.archivedAt === null && candidate.residentType !== "tenant",
    })),
  });
});

router.post("/vehicles/texas-prefix-cleanup", async (req, res): Promise<void> => {
  if (req.body?.apply !== true) {
    res.status(400).json({ error: "Set apply to true after reviewing the cleanup preview" });
    return;
  }

  const candidates = await findTexasPrefixCandidates();
  if (candidates.length === 0) {
    res.json({ corrected: 0, residentIds: [] });
    return;
  }

  const residentIds = [...new Set(
    candidates
      .filter((candidate) => candidate.archivedAt === null && candidate.residentType !== "tenant")
      .map((candidate) => candidate.residentId),
  )];

  await db.transaction(async (tx) => {
    for (const candidate of candidates) {
      await tx
        .update(vehiclesTable)
        .set({ licensePlate: candidate.normalized.licensePlate })
        .where(eq(vehiclesTable.id, candidate.vehicleId));
    }

    if (residentIds.length > 0) {
      await tx
        .update(residentsTable)
        .set({ syncStatus: "pending", syncError: null })
        .where(inArray(residentsTable.id, residentIds));
    }
  });

  await Promise.all(
    candidates.map((candidate) =>
      logActivity(
        "vehicle",
        candidate.vehicleId,
        candidate.normalized.licensePlate,
        "updated",
        "success",
        `Corrected Texas state prefix: ${candidate.licensePlate} → ${candidate.normalized.licensePlate}`,
        req.authUser?.displayName,
      ),
    ),
  );

  req.log.info(
    { corrected: candidates.length, eligibleResidentCount: residentIds.length },
    "Texas license plate prefixes corrected",
  );
  res.json({ corrected: candidates.length, residentIds });
});

router.get("/vehicles/plate-spacing-cleanup", async (_req, res): Promise<void> => {
  const cleanup = await findPlateSpacingCleanup();
  const { candidates, collisions, conflictingSpacedVehicleCount } = cleanup;
  const conflictingVehicleIds = new Set(
    collisions.flatMap((collision) =>
      collision.vehicles
        .filter((vehicle) => candidates.some((candidate) => candidate.vehicleId === vehicle.vehicleId))
        .map((vehicle) => vehicle.vehicleId),
    ),
  );
  const safeCandidates = candidates.filter((candidate) => !conflictingVehicleIds.has(candidate.vehicleId));
  res.json({
    count: candidates.length,
    safeCount: safeCandidates.length,
    collisionGroupCount: collisions.length,
    conflictingSpacedVehicleCount,
    vehicles: candidates.map((candidate) => ({
      vehicleId: candidate.vehicleId,
      residentId: candidate.residentId,
      residentName: `${candidate.firstName} ${candidate.lastName}`,
      originalPlate: candidate.licensePlate,
      correctedPlate: candidate.correctedPlate,
      canSync: candidate.archivedAt === null && candidate.residentType !== "tenant",
    })),
    collisions: collisions.map((collision) => ({
      compactPlate: collision.compactPlate,
      vehicles: collision.vehicles.map((vehicle) => ({
        vehicleId: vehicle.vehicleId,
        residentId: vehicle.residentId,
        residentName: `${vehicle.firstName} ${vehicle.lastName}`,
        storedPlate: vehicle.licensePlate,
        address: vehicle.address || vehicle.unitNumber || null,
      })),
    })),
  });
});

router.post("/vehicles/plate-spacing-cleanup", async (req, res): Promise<void> => {
  if (req.body?.apply !== true) {
    res.status(400).json({ error: "Set apply to true after reviewing the cleanup preview" });
    return;
  }

  const cleanup = await findPlateSpacingCleanup();
  const { candidates, collisions, conflictingSpacedVehicleCount } = cleanup;
  const conflictingVehicleIds = new Set(
    collisions.flatMap((collision) =>
      collision.vehicles
        .filter((vehicle) => candidates.some((candidate) => candidate.vehicleId === vehicle.vehicleId))
        .map((vehicle) => vehicle.vehicleId),
    ),
  );
  const safeCandidates = candidates.filter((candidate) => !conflictingVehicleIds.has(candidate.vehicleId));
  if (candidates.length === 0) {
    res.json({ corrected: 0, residentIds: [] });
    return;
  }
  if (safeCandidates.length === 0) {
    res.json({
      corrected: 0,
      skipped: candidates.length,
      residentIds: [],
      collisionGroupCount: collisions.length,
      conflictingSpacedVehicleCount,
    });
    return;
  }

  const residentIds = [...new Set(
    safeCandidates
      .filter((candidate) => candidate.archivedAt === null && candidate.residentType !== "tenant")
      .map((candidate) => candidate.residentId),
  )];

  await db.transaction(async (tx) => {
    for (const candidate of safeCandidates) {
      await tx
        .update(vehiclesTable)
        .set({ licensePlate: candidate.correctedPlate })
        .where(eq(vehiclesTable.id, candidate.vehicleId));
    }

    if (residentIds.length > 0) {
      await tx
        .update(residentsTable)
        .set({ syncStatus: "pending", syncError: null })
        .where(inArray(residentsTable.id, residentIds));
    }
  });

  await Promise.all(
    safeCandidates.map((candidate) =>
      logActivity(
        "vehicle",
        candidate.vehicleId,
        candidate.correctedPlate,
        "updated",
        "success",
        `Normalized license plate formatting: ${candidate.licensePlate} → ${candidate.correctedPlate}`,
        req.authUser?.displayName,
      ),
    ),
  );

  req.log.info(
    { corrected: safeCandidates.length, skipped: candidates.length - safeCandidates.length, eligibleResidentCount: residentIds.length },
    "License plate formatting normalized",
  );
  res.json({
    corrected: safeCandidates.length,
    skipped: candidates.length - safeCandidates.length,
    residentIds,
    collisionGroupCount: collisions.length,
    conflictingSpacedVehicleCount,
  });
});

router.get("/residents/:residentId/vehicles", async (req, res): Promise<void> => {
  const params = ListResidentVehiclesParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const vehicles = await db.select().from(vehiclesTable).where(eq(vehiclesTable.residentId, params.data.residentId));
  res.json(vehicles);
});

router.post("/residents/:residentId/vehicles", async (req, res): Promise<void> => {
  const params = CreateVehicleParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = CreateVehicleBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [resident] = await db.select().from(residentsTable).where(eq(residentsTable.id, params.data.residentId));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const normalized = normalizeVehiclePlate(parsed.data.licensePlate);
  const [vehicle] = await db.insert(vehiclesTable).values({
    ...parsed.data,
    licensePlate: normalized.licensePlate,
    residentId: params.data.residentId,
  }).returning();

  // Mark resident as pending sync (skip for tenants — they never sync to UniFi)
  if (resident.residentType !== "tenant") {
    await db.update(residentsTable).set({ syncStatus: "pending" }).where(eq(residentsTable.id, params.data.residentId));
  }
  await logActivity("vehicle", vehicle.id, `${parsed.data.licensePlate} (${resident.firstName} ${resident.lastName})`, "created", "success", undefined, req.authUser?.displayName);

  res.status(201).json(vehicle);
});

router.patch("/vehicles/:id", async (req, res): Promise<void> => {
  const params = UpdateVehicleParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateVehicleBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [existingVehicle] = await db.select().from(vehiclesTable).where(eq(vehiclesTable.id, params.data.id));
  if (!existingVehicle) {
    res.status(404).json({ error: "Vehicle not found" });
    return;
  }
  const normalizedUpdate = parsed.data.licensePlate === undefined
    ? null
    : normalizeVehiclePlate(parsed.data.licensePlate);
  const updateData = normalizedUpdate === null
    ? parsed.data
    : {
        ...parsed.data,
        licensePlate: normalizedUpdate.licensePlate,
      };
  const [vehicle] = await db.update(vehiclesTable).set(updateData).where(eq(vehiclesTable.id, params.data.id)).returning();

  await db.update(residentsTable).set({ syncStatus: "pending" }).where(
    and(eq(residentsTable.id, vehicle.residentId), or(isNull(residentsTable.residentType), ne(residentsTable.residentType, "tenant")))
  );
  await logActivity("vehicle", vehicle.id, vehicle.licensePlate, "updated", "success", undefined, req.authUser?.displayName);

  res.json(vehicle);
});

router.delete("/vehicles/:id", async (req, res): Promise<void> => {
  const params = DeleteVehicleParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [vehicle] = await db.select().from(vehiclesTable).where(eq(vehiclesTable.id, params.data.id));
  if (!vehicle) {
    res.status(404).json({ error: "Vehicle not found" });
    return;
  }

  await db.delete(vehiclesTable).where(eq(vehiclesTable.id, params.data.id));
  await db.update(residentsTable).set({ syncStatus: "pending" }).where(
    and(eq(residentsTable.id, vehicle.residentId), or(isNull(residentsTable.residentType), ne(residentsTable.residentType, "tenant")))
  );
  await logActivity("vehicle", vehicle.id, vehicle.licensePlate, "deleted", "info", undefined, req.authUser?.displayName);

  res.sendStatus(204);
});

export default router;
