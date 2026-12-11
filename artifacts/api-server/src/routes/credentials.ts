import { Router, type IRouter } from "express";
import { randomInt } from "node:crypto";
import { eq, and, or, isNull, isNotNull, ne, sql } from "drizzle-orm";
import { db, credentialsTable, residentsTable } from "@workspace/db";
import {
  ListResidentCredentialsParams,
  CreateCredentialParams,
  CreateCredentialBody,
  DeleteCredentialParams,
} from "@workspace/api-zod";
import { logActivity } from "../lib/activity";

const router: IRouter = Router();

/** Advisory lock key that serializes PIN creation across requests. */
const PIN_UNIQUENESS_LOCK = 7_301_442;

router.get("/residents/:residentId/credentials", async (req, res): Promise<void> => {
  const params = ListResidentCredentialsParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const credentials = await db.select().from(credentialsTable).where(eq(credentialsTable.residentId, params.data.residentId));
  res.json(credentials);
});

router.post("/residents/:residentId/credentials", async (req, res): Promise<void> => {
  const params = CreateCredentialParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = CreateCredentialBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [resident] = await db.select().from(residentsTable).where(eq(residentsTable.id, params.data.residentId));
  if (!resident) {
    res.status(404).json({ error: "Resident not found" });
    return;
  }

  const requestedPin = parsed.data.type === "pin" ? parsed.data.pinValue?.trim() || null : null;
  if (requestedPin && !/^\d{4,8}$/.test(requestedPin)) {
    res.status(400).json({ error: "PIN must be 4–8 digits" });
    return;
  }

  // PINs must be unique across residents. The lock serializes PIN creation so
  // two staff members cannot save the same PIN at the same moment.
  const result = await db.transaction(async (tx) => {
    let pinValue: string | null = null;
    if (parsed.data.type === "pin") {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${PIN_UNIQUENESS_LOCK})`);
      const used = await tx
        .select({ pin: credentialsTable.pinValue, residentId: credentialsTable.residentId, firstName: residentsTable.firstName, lastName: residentsTable.lastName })
        .from(credentialsTable)
        .innerJoin(residentsTable, eq(residentsTable.id, credentialsTable.residentId))
        .where(and(eq(credentialsTable.type, "pin"), isNotNull(credentialsTable.pinValue), isNull(residentsTable.archivedAt)));
      const usedPins = new Map(used.map((row) => [row.pin!, row]));
      if (requestedPin) {
        const owner = usedPins.get(requestedPin);
        if (owner) {
          return {
            conflict: owner.residentId === params.data.residentId
              ? "This resident already has that PIN"
              : `That PIN is already used by ${owner.firstName} ${owner.lastName}. Choose a different PIN.`,
          } as const;
        }
        pinValue = requestedPin;
      } else {
        for (let attempt = 0; attempt < 100 && !pinValue; attempt++) {
          const candidate = String(randomInt(100000, 1000000));
          if (!usedPins.has(candidate)) pinValue = candidate;
        }
        if (!pinValue) throw new Error("Could not generate an unused PIN");
      }
    }
    const [credential] = await tx.insert(credentialsTable).values({
      ...parsed.data,
      residentId: params.data.residentId,
      pinValue,
      nfcToken: parsed.data.nfcToken ?? null,
      label: parsed.data.label ?? null,
    }).returning();
    return { credential } as const;
  });
  if ("conflict" in result) {
    res.status(409).json({ error: result.conflict });
    return;
  }
  const { credential } = result;

  // Mark resident as pending sync (skip for tenants — they never sync to UniFi)
  if (resident.residentType !== "tenant") {
    await db.update(residentsTable).set({ syncStatus: "pending" }).where(eq(residentsTable.id, params.data.residentId));
  }
  await logActivity("credential", credential.id, `${parsed.data.type} credential (${resident.firstName} ${resident.lastName})`, "created", "success", undefined, req.authUser?.displayName);

  res.status(201).json(credential);
});

router.delete("/credentials/:id", async (req, res): Promise<void> => {
  const params = DeleteCredentialParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [credential] = await db.select().from(credentialsTable).where(eq(credentialsTable.id, params.data.id));
  if (!credential) {
    res.status(404).json({ error: "Credential not found" });
    return;
  }

  await db.delete(credentialsTable).where(eq(credentialsTable.id, params.data.id));
  await db.update(residentsTable).set({ syncStatus: "pending" }).where(
    and(eq(residentsTable.id, credential.residentId), or(isNull(residentsTable.residentType), ne(residentsTable.residentType, "tenant")))
  );
  await logActivity("credential", credential.id, `${credential.type} credential`, "deleted", "info", undefined, req.authUser?.displayName);

  res.sendStatus(204);
});

export default router;
