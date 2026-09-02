import { Router, type IRouter } from "express";
import { eq, ilike, and, isNull, sql } from "drizzle-orm";
import { db, residentsTable, vehiclesTable } from "@workspace/db";
import { createPortalToken, verifyPortalToken } from "../lib/auth-utils";
import { logActivity } from "../lib/activity";
import { logger } from "../lib/logger";
import {
  assertVehiclePlateAvailable,
  normalizeVehiclePlate,
  VehiclePlateConflictError,
  redactedVehiclePlateConflictResponse,
} from "../lib/vehicle-plate-normalization";
import {
  PortalLookupBody,
  PortalUpdateResidentBody,
  PortalAddVehicleBody,
} from "@workspace/api-zod";

const router: IRouter = Router();

// ─── Simple in-memory rate limiter (per IP, resets every minute) ─────────────
const lookupAttempts = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60_000;

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = lookupAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    lookupAttempts.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT) return false;
  entry.count++;
  return true;
}

// ─── Helper: extract + verify portal token from request header ────────────────
function getPortalResident(req: { headers: Record<string, string | string[] | undefined> }, expectedId: number): boolean {
  const header = req.headers["x-portal-token"];
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return false;
  const payload = verifyPortalToken(raw);
  if (!payload) return false;
  return payload.residentId === expectedId;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toPortalResidentView(resident: typeof residentsTable.$inferSelect, vehicles: typeof vehiclesTable.$inferSelect[]) {
  return {
    id: resident.id,
    firstName: resident.firstName,
    lastName: resident.lastName,
    unitNumber: resident.unitNumber ?? null,
    email: resident.email ?? null,
    phone: resident.phone ?? null,
    secFirstName: resident.secFirstName ?? null,
    secLastName: resident.secLastName ?? null,
    secEmail: resident.secEmail ?? null,
    secPhone: resident.secPhone ?? null,
    vehicles: vehicles.map((v) => ({
      id: v.id,
      licensePlate: v.licensePlate,
      state: v.state ?? null,
      make: v.make ?? null,
      model: v.model ?? null,
      color: v.color ?? null,
      year: v.year ?? null,
      isPrimary: v.isPrimary,
    })),
  };
}

// ─── POST /portal/lookup ──────────────────────────────────────────────────────

router.post("/portal/lookup", async (req, res): Promise<void> => {
  const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
  if (!checkRateLimit(ip)) {
    res.status(429).json({ error: "Too many lookup attempts. Please wait a minute and try again." });
    return;
  }

  const parsed = PortalLookupBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { email, phone, lastName, selectedId } = parsed.data;

  const allMatches = await db
    .select()
    .from(residentsTable)
    .where(
      and(
        sql`TRIM(${residentsTable.email}) ILIKE ${email.trim()}`,
        sql`TRIM(${residentsTable.phone}) ILIKE ${phone.trim()}`,
        sql`TRIM(${residentsTable.lastName}) ILIKE ${lastName.trim()}`,
        isNull(residentsTable.archivedAt),
      ),
    )
    .limit(10);

  if (allMatches.length === 0) {
    res.status(404).json({ error: "No resident found with that information. Please check your details or contact the HOA office." });
    return;
  }

  // Multiple matches — require the caller to pick a specific resident
  if (allMatches.length > 1 && !selectedId) {
    res.status(300).json({
      matches: allMatches.map((r) => ({
        id: r.id,
        maskedName: `${r.firstName.charAt(0)}. ${r.lastName}`,
      })),
    });
    return;
  }

  // Resolve the final resident — either the single match, or the explicitly selected one
  let resident: typeof residentsTable.$inferSelect | undefined;
  if (selectedId) {
    resident = allMatches.find((r) => r.id === selectedId);
    if (!resident) {
      res.status(404).json({ error: "Selected resident does not match the provided email and phone number." });
      return;
    }
  } else {
    resident = allMatches[0];
  }

  if (!resident) {
    res.status(404).json({ error: "No resident found with that email address and phone number." });
    return;
  }

  const vehicles = await db
    .select()
    .from(vehiclesTable)
    .where(eq(vehiclesTable.residentId, resident.id));

  const token = createPortalToken(resident.id);

  res.json({
    token,
    resident: toPortalResidentView(resident, vehicles),
  });
});

// ─── PATCH /portal/:id ────────────────────────────────────────────────────────

router.patch("/portal/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params["id"] ?? "", 10);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid resident ID" });
    return;
  }

  if (!getPortalResident(req, id)) {
    res.status(401).json({ error: "Missing or invalid portal token. Please look up your record again." });
    return;
  }

  const parsed = PortalUpdateResidentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(and(eq(residentsTable.id, id), isNull(residentsTable.archivedAt)))
    .limit(1);

  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const updates: Partial<typeof residentsTable.$inferSelect> = {};
  const d = parsed.data;
  if (d.email !== undefined) updates.email = d.email ?? "";
  if (d.phone !== undefined) updates.phone = d.phone ?? "";
  if (d.secFirstName !== undefined) updates.secFirstName = d.secFirstName ?? null;
  if (d.secLastName !== undefined) updates.secLastName = d.secLastName ?? null;
  if (d.secEmail !== undefined) updates.secEmail = d.secEmail ?? null;
  if (d.secPhone !== undefined) updates.secPhone = d.secPhone ?? null;

  const [updated] = await db
    .update(residentsTable)
    .set({ ...updates, syncStatus: "pending" })
    .where(eq(residentsTable.id, id))
    .returning();

  if (!updated) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const vehicles = await db.select().from(vehiclesTable).where(eq(vehiclesTable.residentId, id));

  await logActivity(
    "resident",
    updated.id,
    `${updated.firstName} ${updated.lastName}`,
    "updated",
    "success",
    "Self-updated via resident portal",
    "resident (self-service)",
  ).catch((err) => logger.warn({ err }, "portal: logActivity failed"));

  res.json(toPortalResidentView(updated, vehicles));
});

// ─── POST /portal/:id/vehicles ────────────────────────────────────────────────

router.post("/portal/:id/vehicles", async (req, res): Promise<void> => {
  const id = parseInt(req.params["id"] ?? "", 10);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid resident ID" });
    return;
  }

  if (!getPortalResident(req, id)) {
    res.status(401).json({ error: "Missing or invalid portal token. Please look up your record again." });
    return;
  }

  const parsed = PortalAddVehicleBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(and(eq(residentsTable.id, id), isNull(residentsTable.archivedAt)))
    .limit(1);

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
      await assertVehiclePlateAvailable(tx, normalized.licensePlate);
      return tx
        .insert(vehiclesTable)
        .values({
          residentId: id,
          licensePlate: normalized.licensePlate,
          state: parsed.data.state ?? null,
          make: parsed.data.make ?? null,
          model: parsed.data.model ?? null,
          color: parsed.data.color ?? null,
          year: parsed.data.year ?? null,
          isPrimary: false,
        })
        .returning();
    });
  } catch (error) {
    if (error instanceof VehiclePlateConflictError) {
      res.status(409).json(redactedVehiclePlateConflictResponse());
      return;
    }
    throw error;
  }
  if (!vehicle) {
    res.status(500).json({ error: "Could not add vehicle" });
    return;
  }

  // Mark resident as pending sync
  await db
    .update(residentsTable)
    .set({ syncStatus: "pending" })
    .where(eq(residentsTable.id, id));

  await logActivity(
    "resident",
    resident.id,
    `${resident.firstName} ${resident.lastName}`,
    "updated",
    "success",
    `Added vehicle ${vehicle!.licensePlate} via resident self-service portal`,
    "resident (self-service)",
  ).catch((err) => logger.warn({ err }, "portal: logActivity failed"));

  res.status(201).json({
    id: vehicle!.id,
    licensePlate: vehicle!.licensePlate,
    state: vehicle!.state ?? null,
    make: vehicle!.make ?? null,
    model: vehicle!.model ?? null,
    color: vehicle!.color ?? null,
    year: vehicle!.year ?? null,
    isPrimary: vehicle!.isPrimary,
  });
});

// ─── DELETE /portal/:id/vehicles/:vehicleId ───────────────────────────────────

router.delete("/portal/:id/vehicles/:vehicleId", async (req, res): Promise<void> => {
  const id = parseInt(req.params["id"] ?? "", 10);
  const vehicleId = parseInt(req.params["vehicleId"] ?? "", 10);

  if (!Number.isFinite(id) || !Number.isFinite(vehicleId)) {
    res.status(400).json({ error: "Invalid ID" });
    return;
  }

  if (!getPortalResident(req, id)) {
    res.status(401).json({ error: "Missing or invalid portal token. Please look up your record again." });
    return;
  }

  const [vehicle] = await db
    .select()
    .from(vehiclesTable)
    .where(and(eq(vehiclesTable.id, vehicleId), eq(vehiclesTable.residentId, id)))
    .limit(1);

  if (!vehicle) {
    res.status(404).json({ error: "Vehicle not found" });
    return;
  }

  await db.delete(vehiclesTable).where(eq(vehiclesTable.id, vehicleId));

  const [resident] = await db
    .select()
    .from(residentsTable)
    .where(and(eq(residentsTable.id, id), isNull(residentsTable.archivedAt)))
    .limit(1);
  if (resident) {
    await db
      .update(residentsTable)
      .set({ syncStatus: "pending" })
      .where(eq(residentsTable.id, id));

    await logActivity(
      "resident",
      resident.id,
      `${resident.firstName} ${resident.lastName}`,
      "updated",
      "success",
      `Removed vehicle ${vehicle.licensePlate} via resident self-service portal`,
      "resident (self-service)",
    ).catch((err) => logger.warn({ err }, "portal: logActivity failed"));
  }

  res.status(204).end();
});

export default router;
