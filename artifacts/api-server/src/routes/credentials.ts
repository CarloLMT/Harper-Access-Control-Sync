import { Router, type IRouter } from "express";
import { eq, and, or, isNull, ne } from "drizzle-orm";
import { db, credentialsTable, residentsTable } from "@workspace/db";
import {
  ListResidentCredentialsParams,
  CreateCredentialParams,
  CreateCredentialBody,
  DeleteCredentialParams,
} from "@workspace/api-zod";
import { logActivity } from "../lib/activity";

const router: IRouter = Router();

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

  const [credential] = await db.insert(credentialsTable).values({
    ...parsed.data,
    residentId: params.data.residentId,
    pinValue: parsed.data.pinValue ?? null,
    nfcToken: parsed.data.nfcToken ?? null,
    label: parsed.data.label ?? null,
  }).returning();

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
