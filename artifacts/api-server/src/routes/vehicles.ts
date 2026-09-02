import { Router, type IRouter, type Response } from "express";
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
  assertVehiclePlateAvailable,
  lockVehiclePlate,
  normalizeVehiclePlate,
  removeVehiclePlateFormatting,
  VehiclePlateConflictError,
  vehiclePlateConflictResponse,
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
    const compactPlate = normalizeVehiclePlate(row.licensePlate).licensePlate;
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

async function findActivePlateCollisions() {
  const rows = await db
    .select({
      vehicleId: vehiclesTable.id,
      residentId: residentsTable.id,
      firstName: residentsTable.firstName,
      lastName: residentsTable.lastName,
      address: residentsTable.address,
      unitNumber: residentsTable.unitNumber,
      storedPlate: vehiclesTable.licensePlate,
    })
    .from(vehiclesTable)
    .innerJoin(residentsTable, eq(vehiclesTable.residentId, residentsTable.id))
    .where(isNull(residentsTable.archivedAt));

  const byPlate = new Map<string, typeof rows>();
  for (const row of rows) {
    const normalizedPlate = normalizeVehiclePlate(row.storedPlate).licensePlate;
    if (!normalizedPlate) continue;
    const group = byPlate.get(normalizedPlate) ?? [];
    group.push(row);
    byPlate.set(normalizedPlate, group);
  }

  return [...byPlate.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([normalizedPlate, group]) => ({
      normalizedPlate,
      vehicles: group.map((vehicle) => ({
        vehicleId: vehicle.vehicleId,
        residentId: vehicle.residentId,
        residentName: `${vehicle.firstName} ${vehicle.lastName}`.trim(),
        storedPlate: vehicle.storedPlate,
        address: vehicle.address || vehicle.unitNumber || null,
        isMalformed: vehicle.storedPlate !== normalizedPlate,
      })),
    }));
}

async function findAllNormalizedCollisionVehicleIds(): Promise<Set<number>> {
  const rows = await db
    .select({
      vehicleId: vehiclesTable.id,
      storedPlate: vehiclesTable.licensePlate,
    })
    .from(vehiclesTable);
  const byPlate = new Map<string, number[]>();
  for (const row of rows) {
    const normalizedPlate = normalizeVehiclePlate(row.storedPlate).licensePlate;
    if (!normalizedPlate) continue;
    const ids = byPlate.get(normalizedPlate) ?? [];
    ids.push(row.vehicleId);
    byPlate.set(normalizedPlate, ids);
  }
  return new Set(
    [...byPlate.values()]
      .filter((ids) => ids.length > 1)
      .flat(),
  );
}

function sendPlateConflict(res: Response, error: unknown): boolean {
  if (error instanceof VehiclePlateConflictError) {
    res.status(409).json(vehiclePlateConflictResponse(error));
    return true;
  }
  return false;
}

router.get("/vehicles/texas-prefix-cleanup", async (_req, res): Promise<void> => {
  const candidates = await findTexasPrefixCandidates();
  const collisionVehicleIds = await findAllNormalizedCollisionVehicleIds();
  const safeCandidates = candidates.filter((candidate) => !collisionVehicleIds.has(candidate.vehicleId));
  res.json({
    count: safeCandidates.length,
    skippedCollisionCount: candidates.length - safeCandidates.length,
    vehicles: safeCandidates.map((candidate) => ({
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
  const collisionVehicleIds = await findAllNormalizedCollisionVehicleIds();
  const safeCandidates = candidates.filter((candidate) => !collisionVehicleIds.has(candidate.vehicleId));
  if (safeCandidates.length === 0) {
    res.json({ corrected: 0, residentIds: [] });
    return;
  }

  const residentIds = [...new Set(
    safeCandidates
      .filter((candidate) => candidate.archivedAt === null && candidate.residentType !== "tenant")
      .map((candidate) => candidate.residentId),
  )];

  await db.transaction(async (tx) => {
    for (const candidate of safeCandidates) {
      await assertVehiclePlateAvailable(tx, candidate.normalized.licensePlate, candidate.vehicleId);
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
    safeCandidates.map((candidate) =>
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
    { corrected: safeCandidates.length, skipped: candidates.length - safeCandidates.length, eligibleResidentCount: residentIds.length },
    "Texas license plate prefixes corrected",
  );
  res.json({ corrected: safeCandidates.length, skipped: candidates.length - safeCandidates.length, residentIds });
});

router.get("/vehicles/plate-spacing-cleanup", async (_req, res): Promise<void> => {
  const cleanup = await findPlateSpacingCleanup();
  const { candidates, collisions, conflictingSpacedVehicleCount } = cleanup;
  const conflictingVehicleIds = await findAllNormalizedCollisionVehicleIds();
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
  const conflictingVehicleIds = await findAllNormalizedCollisionVehicleIds();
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
      await assertVehiclePlateAvailable(tx, candidate.correctedPlate.toUpperCase(), candidate.vehicleId);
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

// ─── Existing normalized plate collisions ─────────────────────────────────────

router.get("/vehicles/plate-collisions", async (_req, res): Promise<void> => {
  const groups = await findActivePlateCollisions();
  res.json({
    count: groups.length,
    vehicleCount: groups.reduce((sum, group) => sum + group.vehicles.length, 0),
    groups,
  });
});

router.post("/vehicles/plate-collisions/resolve", async (req, res): Promise<void> => {
  const vehicleId = Number(req.body?.vehicleId);
  const rawPlate = typeof req.body?.normalizedPlate === "string" ? req.body.normalizedPlate : "";
  const normalizedPlate = normalizeVehiclePlate(rawPlate).licensePlate;
  if (!Number.isInteger(vehicleId) || vehicleId <= 0 || !normalizedPlate) {
    res.status(400).json({ error: "vehicleId and normalizedPlate are required" });
    return;
  }

  try {
    const resolution = await db.transaction(async (tx) => {
      // This also takes the plate lock before reading the group, so a new
      // vehicle cannot claim the plate while staff are resolving it.
      let conflicts: Awaited<ReturnType<typeof import("../lib/vehicle-plate-normalization").findVehiclePlateConflicts>> = [];
      try {
        await assertVehiclePlateAvailable(tx, normalizedPlate, vehicleId);
      } catch (error) {
        if (error instanceof VehiclePlateConflictError) {
          conflicts = error.conflicts;
        } else {
          throw error;
        }
      }
      const group = await tx
        .select({
          vehicleId: vehiclesTable.id,
          residentId: vehiclesTable.residentId,
          storedPlate: vehiclesTable.licensePlate,
          residentType: residentsTable.residentType,
        })
        .from(vehiclesTable)
        .innerJoin(residentsTable, eq(vehiclesTable.residentId, residentsTable.id))
        .where(isNull(residentsTable.archivedAt));
      const matching = group.filter((vehicle) => normalizeVehiclePlate(vehicle.storedPlate).licensePlate === normalizedPlate);
      const chosen = matching.find((vehicle) => vehicle.vehicleId === vehicleId);

      // A vehicle that is not currently part of the active collision cannot
      // be promoted as an owner.
      if (!chosen || matching.length < 2) {
        throw new Error("That vehicle is no longer part of an active plate collision.");
      }

      const removedVehicleIds = matching
        .filter((vehicle) => vehicle.vehicleId !== chosen.vehicleId)
        .map((vehicle) => vehicle.vehicleId);
      const residentIds = [...new Set(matching.map((vehicle) => vehicle.residentId))];
      const syncResidentIds = [...new Set(
        matching
          .filter((vehicle) => vehicle.residentType !== "tenant")
          .map((vehicle) => vehicle.residentId),
      )];
      await tx.delete(vehiclesTable).where(inArray(vehiclesTable.id, removedVehicleIds));
      const [updated] = await tx
        .update(vehiclesTable)
        .set({
          licensePlate: normalizedPlate,
        })
        .where(eq(vehiclesTable.id, chosen.vehicleId))
        .returning();
      if (syncResidentIds.length > 0) {
        await tx
          .update(residentsTable)
          .set({ syncStatus: "pending", syncError: null })
          .where(inArray(residentsTable.id, syncResidentIds));
      }

      return { updated, removedVehicleIds, residentIds, conflicts };
    });

    if (!resolution.updated) {
      res.status(500).json({ error: "Could not confirm the plate owner" });
      return;
    }
    await logActivity(
      "vehicle",
      resolution.updated.id,
      resolution.updated.licensePlate,
      "updated",
      "success",
      `Confirmed plate ownership and removed ${resolution.removedVehicleIds.length} duplicate vehicle assignment(s)`,
      req.authUser?.displayName,
    );
    await Promise.all(
      resolution.removedVehicleIds.map((removedVehicleId) =>
        logActivity(
          "vehicle",
          removedVehicleId,
          normalizedPlate,
          "deleted",
          "info",
          `Removed duplicate assignment after confirming vehicle ${resolution.updated!.id} as the plate owner`,
          req.authUser?.displayName,
        ),
      ),
    );
    res.json({
      normalizedPlate,
      owner: resolution.updated,
      removedVehicleIds: resolution.removedVehicleIds,
      residentIds: resolution.residentIds,
    });
  } catch (error) {
    if (sendPlateConflict(res, error)) return;
    if (error instanceof Error && error.message.includes("no longer part")) {
      res.status(409).json({ code: "PLATE_COLLISION_CHANGED", error: error.message });
      return;
    }
    throw error;
  }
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
  if (!normalized.licensePlate) {
    res.status(400).json({ error: "License plate cannot be empty" });
    return;
  }

  let vehicle: typeof vehiclesTable.$inferSelect | undefined;
  try {
    [vehicle] = await db.transaction(async (tx) => {
      const [currentResident] = await tx
        .select({ archivedAt: residentsTable.archivedAt })
        .from(residentsTable)
        .where(eq(residentsTable.id, params.data.residentId))
        .for("update");
      if (!currentResident) return [];
      if (currentResident.archivedAt) {
        await lockVehiclePlate(tx, normalized.licensePlate);
      } else {
        await assertVehiclePlateAvailable(tx, normalized.licensePlate);
      }
      return tx.insert(vehiclesTable).values({
        ...parsed.data,
        licensePlate: normalized.licensePlate,
        residentId: params.data.residentId,
      }).returning();
    });
  } catch (error) {
    if (sendPlateConflict(res, error)) return;
    throw error;
  }
  if (!vehicle) {
    res.status(500).json({ error: "Could not create vehicle" });
    return;
  }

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

  try {
    const vehicle = await db.transaction(async (tx) => {
      const [existingVehicle] = await tx.select().from(vehiclesTable).where(eq(vehiclesTable.id, params.data.id));
      if (!existingVehicle) return undefined;
      const [owner] = await tx
        .select({ archivedAt: residentsTable.archivedAt })
        .from(residentsTable)
        .where(eq(residentsTable.id, existingVehicle.residentId))
        .for("update");
      if (!owner) return undefined;
      const normalizedUpdate = normalizeVehiclePlate(parsed.data.licensePlate ?? existingVehicle.licensePlate);
      if (!normalizedUpdate.licensePlate) {
        throw new Error("License plate cannot be empty");
      }
      if (owner.archivedAt) {
        await lockVehiclePlate(tx, normalizedUpdate.licensePlate);
      } else {
        await assertVehiclePlateAvailable(tx, normalizedUpdate.licensePlate, params.data.id);
      }
      return (await tx.update(vehiclesTable).set({
        ...parsed.data,
        licensePlate: normalizedUpdate.licensePlate,
      }).where(eq(vehiclesTable.id, params.data.id)).returning())[0];
    });
    if (!vehicle) {
      res.status(404).json({ error: "Vehicle not found" });
      return;
    }

    await db.update(residentsTable).set({ syncStatus: "pending" }).where(
      and(eq(residentsTable.id, vehicle.residentId), or(isNull(residentsTable.residentType), ne(residentsTable.residentType, "tenant")))
    );
    await logActivity("vehicle", vehicle.id, vehicle.licensePlate, "updated", "success", undefined, req.authUser?.displayName);

    res.json(vehicle);
  } catch (error) {
    if (sendPlateConflict(res, error)) return;
    if (error instanceof Error && error.message === "License plate cannot be empty") {
      res.status(400).json({ error: error.message });
      return;
    }
    throw error;
  }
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
