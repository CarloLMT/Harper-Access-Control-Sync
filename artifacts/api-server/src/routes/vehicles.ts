import { Router, type IRouter } from "express";
import { eq, and, or, isNull, ne } from "drizzle-orm";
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

const router: IRouter = Router();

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

  const [vehicle] = await db.insert(vehiclesTable).values({
    ...parsed.data,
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

  const [vehicle] = await db.update(vehiclesTable).set(parsed.data).where(eq(vehiclesTable.id, params.data.id)).returning();
  if (!vehicle) {
    res.status(404).json({ error: "Vehicle not found" });
    return;
  }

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
