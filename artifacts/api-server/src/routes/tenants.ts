import { Router, type IRouter } from "express";
import { eq, ilike, sql } from "drizzle-orm";
import { db, tenantRegistrationsTable, residentsTable } from "@workspace/db";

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
  createdAt: tenantRegistrationsTable.createdAt,
} as const;

// GET /tenants — list all tenant registrations
router.get("/tenants", async (req, res): Promise<void> => {
  const search = typeof req.query["search"] === "string" ? req.query["search"].trim() : "";

  const rows = await db
    .select(tenantSelectCols)
    .from(tenantRegistrationsTable)
    .innerJoin(residentsTable, eq(tenantRegistrationsTable.residentId, residentsTable.id))
    .where(
      search
        ? ilike(
            sql`CONCAT(${residentsTable.firstName}, ' ', ${residentsTable.lastName}, ' ', ${residentsTable.email}, ' ', ${residentsTable.address})`,
            `%${search}%`,
          )
        : undefined,
    )
    .orderBy(tenantRegistrationsTable.createdAt);

  res.json(rows);
});

// GET /tenants/:id — get a single tenant registration
router.get("/tenants/:id", async (req, res): Promise<void> => {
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

export default router;
