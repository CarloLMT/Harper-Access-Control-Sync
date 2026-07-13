import { Router, type IRouter } from "express";
import multer from "multer";
import { eq, ilike, sql, and, lt, gte, lte, isNotNull, desc } from "drizzle-orm";
import { db, tenantRegistrationsTable, residentsTable } from "@workspace/db";
import { requireStaff } from "../middleware/auth";
import { uploadLeaseDocument, downloadLeaseDocument } from "../lib/lease-storage";

const leaseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only PDF and image files are accepted"));
    }
  },
});

const router: IRouter = Router();

const tenantSelectCols = {
  id: tenantRegistrationsTable.id,
  residentId: tenantRegistrationsTable.residentId,
  firstName: residentsTable.firstName,
  lastName: residentsTable.lastName,
  address: residentsTable.address,
  propertyAddress: tenantRegistrationsTable.propertyAddress,
  email: residentsTable.email,
  phone: residentsTable.phone,
  landlordName: tenantRegistrationsTable.landlordName,
  landlordPhone: tenantRegistrationsTable.landlordPhone,
  landlordEmail: tenantRegistrationsTable.landlordEmail,
  leaseStart: tenantRegistrationsTable.leaseStart,
  leaseEnd: tenantRegistrationsTable.leaseEnd,
  notes: tenantRegistrationsTable.notes,
  status: tenantRegistrationsTable.status,
  leaseDocumentPath: tenantRegistrationsTable.leaseDocumentPath,
  leaseDocumentOriginalName: tenantRegistrationsTable.leaseDocumentOriginalName,
  approvedAt: tenantRegistrationsTable.approvedAt,
  approvedBy: tenantRegistrationsTable.approvedBy,
  rejectedAt: tenantRegistrationsTable.rejectedAt,
  rejectedReason: tenantRegistrationsTable.rejectedReason,
  isLatest: tenantRegistrationsTable.isLatest,
  leaseExpiresAt: residentsTable.leaseExpiresAt,
  createdAt: tenantRegistrationsTable.createdAt,
} as const;

// GET /tenants — list all tenant registrations
router.get("/tenants", requireStaff, async (req, res): Promise<void> => {
  const search = typeof req.query["search"] === "string" ? req.query["search"].trim() : "";
  const expiryFilter =
    typeof req.query["expiryFilter"] === "string" ? req.query["expiryFilter"].trim() : "";
  const residentIdRaw = req.query["residentId"];
  const residentId =
    typeof residentIdRaw === "string" && /^\d+$/.test(residentIdRaw)
      ? parseInt(residentIdRaw, 10)
      : null;

  const now = new Date();
  const thirtyDaysOut = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  const conditions: ReturnType<typeof and>[] = [];

  if (residentId) {
    conditions.push(eq(tenantRegistrationsTable.residentId, residentId));
  }

  if (search) {
    conditions.push(
      ilike(
        sql`CONCAT(${residentsTable.firstName}, ' ', ${residentsTable.lastName}, ' ', ${residentsTable.email}, ' ', ${residentsTable.address})`,
        `%${search}%`,
      ),
    );
  }

  if (expiryFilter === "expired") {
    conditions.push(
      and(isNotNull(residentsTable.leaseExpiresAt), lt(residentsTable.leaseExpiresAt, now)),
    );
  } else if (expiryFilter === "expiring_soon") {
    conditions.push(
      and(
        isNotNull(residentsTable.leaseExpiresAt),
        gte(residentsTable.leaseExpiresAt, now),
        lte(residentsTable.leaseExpiresAt, thirtyDaysOut),
      ),
    );
  }

  const rows = await db
    .select(tenantSelectCols)
    .from(tenantRegistrationsTable)
    .innerJoin(residentsTable, eq(tenantRegistrationsTable.residentId, residentsTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(tenantRegistrationsTable.createdAt));

  res.json(rows);
});

// GET /tenants/:id — get a single tenant registration
router.get("/tenants/:id", requireStaff, async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid registration ID" });
    return;
  }

  const [row] = await db
    .select(tenantSelectCols)
    .from(tenantRegistrationsTable)
    .innerJoin(residentsTable, eq(tenantRegistrationsTable.residentId, residentsTable.id))
    .where(eq(tenantRegistrationsTable.id, id));

  if (!row) {
    res.status(404).json({ error: "Registration not found" });
    return;
  }

  res.json(row);
});

// POST /tenants/:id/approve — staff: approve a tenant registration
router.post("/tenants/:id/approve", requireStaff, async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid registration ID" });
    return;
  }

  const body = req.body as Record<string, unknown>;
  const leaseStart = typeof body["leaseStart"] === "string" ? body["leaseStart"].trim() : "";
  const leaseEnd = typeof body["leaseEnd"] === "string" ? body["leaseEnd"].trim() : "";

  if (!leaseStart || !leaseEnd) {
    res.status(400).json({ error: "leaseStart and leaseEnd are required" });
    return;
  }

  const leaseEndDate = new Date(leaseEnd);
  if (isNaN(leaseEndDate.getTime())) {
    res.status(400).json({ error: "leaseEnd is not a valid date" });
    return;
  }

  const [reg] = await db
    .select({ id: tenantRegistrationsTable.id, residentId: tenantRegistrationsTable.residentId })
    .from(tenantRegistrationsTable)
    .where(eq(tenantRegistrationsTable.id, id));

  if (!reg) {
    res.status(404).json({ error: "Registration not found" });
    return;
  }

  const approvedBy = req.authUser?.username ?? "staff";
  const approvedAt = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(tenantRegistrationsTable)
      .set({
        status: "approved",
        leaseStart,
        leaseEnd,
        approvedAt,
        approvedBy,
        rejectedAt: null,
        rejectedReason: null,
      })
      .where(eq(tenantRegistrationsTable.id, id));

    await tx
      .update(residentsTable)
      .set({
        leaseExpiresAt: leaseEndDate,
        syncStatus: "pending",
        syncError: null,
      })
      .where(eq(residentsTable.id, reg.residentId));
  });

  req.log.info({ registrationId: id, residentId: reg.residentId, leaseEnd }, "Tenant registration approved");

  const [updated] = await db
    .select(tenantSelectCols)
    .from(tenantRegistrationsTable)
    .innerJoin(residentsTable, eq(tenantRegistrationsTable.residentId, residentsTable.id))
    .where(eq(tenantRegistrationsTable.id, id));

  res.json(updated);
});

// POST /tenants/:id/reject — staff: reject a tenant registration
router.post("/tenants/:id/reject", requireStaff, async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid registration ID" });
    return;
  }

  const [reg] = await db
    .select({ id: tenantRegistrationsTable.id, residentId: tenantRegistrationsTable.residentId })
    .from(tenantRegistrationsTable)
    .where(eq(tenantRegistrationsTable.id, id));

  if (!reg) {
    res.status(404).json({ error: "Registration not found" });
    return;
  }

  const body = req.body as Record<string, unknown>;
  const reason = typeof body["reason"] === "string" ? body["reason"].trim() : null;

  await db.transaction(async (tx) => {
    await tx
      .update(tenantRegistrationsTable)
      .set({
        status: "rejected",
        rejectedAt: new Date(),
        rejectedReason: reason || null,
        approvedAt: null,
        approvedBy: null,
      })
      .where(eq(tenantRegistrationsTable.id, id));

    await tx
      .update(residentsTable)
      .set({ leaseExpiresAt: null, syncStatus: "pending", syncError: null })
      .where(eq(residentsTable.id, reg.residentId));
  });

  req.log.info({ registrationId: id, residentId: reg.residentId, reason }, "Tenant registration rejected");

  const [updated] = await db
    .select(tenantSelectCols)
    .from(tenantRegistrationsTable)
    .innerJoin(residentsTable, eq(tenantRegistrationsTable.residentId, residentsTable.id))
    .where(eq(tenantRegistrationsTable.id, id));

  res.json(updated);
});

// POST /tenants/:id/lease-document — staff: upload or replace lease document
router.post(
  "/tenants/:id/lease-document",
  requireStaff,
  (req, res, next) => {
    leaseUpload.single("leaseDocument")(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "File upload error" });
        return;
      }
      next();
    });
  },
  async (req, res): Promise<void> => {
    const id = Number(req.params["id"]);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid registration ID" });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: "leaseDocument file is required" });
      return;
    }

    const [existing] = await db
      .select({ id: tenantRegistrationsTable.id })
      .from(tenantRegistrationsTable)
      .where(eq(tenantRegistrationsTable.id, id));

    if (!existing) {
      res.status(404).json({ error: "Registration not found" });
      return;
    }

    try {
      const result = await uploadLeaseDocument(
        req.file.buffer,
        req.file.mimetype,
        req.file.originalname,
      );

      const [updated] = await db
        .update(tenantRegistrationsTable)
        .set({
          leaseDocumentPath: result.storagePath,
          leaseDocumentOriginalName: result.originalName,
        })
        .where(eq(tenantRegistrationsTable.id, id))
        .returning({ id: tenantRegistrationsTable.id });

      req.log.info({ registrationId: updated!.id, fileName: result.originalName }, "Lease document uploaded by staff");

      const [reg] = await db
        .select(tenantSelectCols)
        .from(tenantRegistrationsTable)
        .innerJoin(residentsTable, eq(tenantRegistrationsTable.residentId, residentsTable.id))
        .where(eq(tenantRegistrationsTable.id, id));

      res.json(reg);
    } catch (err) {
      req.log.error({ err, registrationId: id }, "Failed to upload lease document");
      res.status(500).json({ error: "Failed to upload lease document. Please try again." });
    }
  },
);

// GET /tenants/:id/lease-document — staff: stream the uploaded lease document
router.get("/tenants/:id/lease-document", requireStaff, async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid registration ID" });
    return;
  }

  const [reg] = await db
    .select({
      leaseDocumentPath: tenantRegistrationsTable.leaseDocumentPath,
      leaseDocumentOriginalName: tenantRegistrationsTable.leaseDocumentOriginalName,
    })
    .from(tenantRegistrationsTable)
    .where(eq(tenantRegistrationsTable.id, id));

  if (!reg) {
    res.status(404).json({ error: "Registration not found" });
    return;
  }

  if (!reg.leaseDocumentPath) {
    res.status(404).json({ error: "No lease document uploaded for this registration" });
    return;
  }

  try {
    const { stream, contentType, originalName } = await downloadLeaseDocument(reg.leaseDocumentPath);
    const displayName = reg.leaseDocumentOriginalName ?? originalName;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `inline; filename="${displayName}"`);
    stream.pipe(res);
  } catch (err) {
    req.log.error({ err, registrationId: id }, "Failed to stream lease document");
    res.status(404).json({ error: "Lease document not found or unavailable" });
  }
});

export default router;
