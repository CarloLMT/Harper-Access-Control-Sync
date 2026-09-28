import { Router, type IRouter } from "express";
import { isBuiltinAdmin } from "../lib/admin-access";
import { and, eq, ilike, sql } from "drizzle-orm";
import multer from "multer";
import { toTitleCase, toLowerEmail } from "../lib/format";
import {
  assertVehiclePlateAvailable,
  normalizeVehiclePlate,
  VehiclePlateConflictError,
  redactedVehiclePlateConflictResponse,
} from "../lib/vehicle-plate-normalization";
import { sendRenewalConfirmationEmail } from "../lib/email";
import { uploadLeaseDocument, isAllowedMimeType } from "../lib/lease-storage";
import {
  RunSetupBody,
  LoginBody,
  CreatePortalUserBody,
  UpdatePortalUserBody,
} from "@workspace/api-zod";
import {
  db,
  usersTable,
  residentsTable,
  vehiclesTable,
  accessPoliciesTable,
  residentAccessPoliciesTable,
  groupsTable,
  residentGroupsTable,
  poolRegistrationsTable,
  poolAccessPersonsTable,
  tenantRegistrationsTable,
  activityLogsTable,
} from "@workspace/db";
import {
  hashPassword,
  verifyPassword,
  createToken,
  COOKIE_NAME,
  TOKEN_EXPIRY_MS,
} from "../lib/auth-utils";
import { requireAuth, requireStaff } from "../middleware/auth";
import {
  assertResidentIdentityAvailable,
  ResidentIdentityConflictError,
} from "../lib/resident-identity";

const router: IRouter = Router();

const leaseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (isAllowedMimeType(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only PDF and image files are accepted"));
    }
  },
});

function cookieOpts(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env["NODE_ENV"] === "production",
    maxAge,
  };
}

// ─── Public endpoints ──────────────────────────────────────────────────────────

interface VehicleInput {
  year?: string;
  make?: string;
  model?: string;
  color?: string;
  licensePlate?: string;
  rfidTag?: string;
  nfcCard?: string;
}

// Helper: assign "Residents" group + all "Residents Access*" policies to a resident row
type ResidentDefaultsExecutor = Pick<typeof db, "select" | "insert">;

async function applyResidentDefaults(executor: ResidentDefaultsExecutor, residentId: number) {
  const [residentsGroup] = await executor
    .select({ id: groupsTable.id })
    .from(groupsTable)
    .where(eq(groupsTable.name, "Residents"))
    .limit(1);
  if (residentsGroup) {
    await executor
      .insert(residentGroupsTable)
      .values({ residentId, groupId: residentsGroup.id })
      .onConflictDoNothing();
  }
  const residentsPolicies = await executor
    .select({ id: accessPoliciesTable.id })
    .from(accessPoliciesTable)
    .where(ilike(accessPoliciesTable.name, "Residents Access%"));
  if (residentsPolicies.length > 0) {
    await executor
      .insert(residentAccessPoliciesTable)
      .values(residentsPolicies.map((p) => ({ residentId, policyId: p.id })))
      .onConflictDoNothing();
  }
}

// POST /auth/residents/register — public self-registration for community members
router.post("/auth/residents/register", async (req, res): Promise<void> => {
  const body = req.body as Record<string, unknown>;

  const str = (key: string) =>
    typeof body[key] === "string" ? (body[key] as string).trim() : "";

  const firstName = toTitleCase(str("firstName"));
  const lastName = toTitleCase(str("lastName"));
  const address = str("address");
  const email = toLowerEmail(str("email"));
  const phone = str("phone");

  if (!firstName || !lastName || !address || !email || !phone) {
    res.status(400).json({ error: "All required fields must be provided" });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: "Invalid email address" });
    return;
  }

  const sec = body["secondaryContact"] as Record<string, string> | undefined;
  const secFirstName = sec?.["firstName"] ? toTitleCase(sec["firstName"].trim()) : null;
  const secLastName = sec?.["lastName"] ? toTitleCase(sec["lastName"].trim()) : null;
  const secAddress = sec?.["address"]?.trim() || null;
  const secEmail = sec?.["email"] ? toLowerEmail(sec["email"].trim()) : null;
  const secPhone = sec?.["phone"]?.trim() || null;

  const vehicles = Array.isArray(body["vehicles"])
    ? (body["vehicles"] as VehicleInput[])
    : [];

  try {
    const result = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(eq(residentsTable.email, email))
        .limit(1);
      if (existing) {
        throw new ResidentIdentityConflictError(
          "RESIDENT_EMAIL_EXISTS",
          "An account with this email already exists",
        );
      }

      if (secEmail) {
        const [secExisting] = await tx
          .select({ id: residentsTable.id })
          .from(residentsTable)
          .where(eq(residentsTable.email, secEmail))
          .limit(1);
        if (secExisting) {
          throw new ResidentIdentityConflictError(
            "RESIDENT_SECONDARY_EMAIL_EXISTS",
            "An account with the secondary contact email already exists",
          );
        }
      }

      const secondaryCreatesRow = !!secFirstName && !!secEmail && secEmail !== email;
      await assertResidentIdentityAvailable(tx, [
        { firstName, lastName, address, email, phone, role: "resident" },
        ...(secondaryCreatesRow
          ? [{ firstName: secFirstName!, lastName: secLastName ?? "", address: secAddress ?? address, email: secEmail, phone: secPhone, role: "resident" }]
          : []),
      ]);

      const [resident] = await tx
        .insert(residentsTable)
        .values({
          firstName,
          lastName,
          unitNumber: address,
          address,
          email,
          phone,
          role: "resident",
          source: "resisync",
          syncStatus: "pending",
          selfRegistered: true,
          secFirstName,
          secLastName,
          secAddress,
          secEmail,
          secPhone,
        })
        .returning({ id: residentsTable.id });

      const validVehicles = vehicles.filter((v) => v.licensePlate?.trim());
      if (validVehicles.length > 0) {
        for (const [i, v] of validVehicles.entries()) {
          const normalized = normalizeVehiclePlate(v.licensePlate ?? "");
          await assertVehiclePlateAvailable(tx, normalized.licensePlate);
          await tx.insert(vehiclesTable).values({
            residentId: resident.id,
            licensePlate: normalized.licensePlate,
            make: v.make?.trim() ?? null,
            model: v.model?.trim() ?? null,
            color: v.color?.trim() ?? null,
            year: v.year?.trim() ?? null,
            rfidTag: v.rfidTag?.trim() ?? null,
            nfcCard: v.nfcCard?.trim() ?? null,
            isPrimary: i === 0,
          });
        }
      }

      await applyResidentDefaults(tx, resident.id);

      let secResidentId: number | undefined;
      if (secondaryCreatesRow) {
        const [secResident] = await tx
          .insert(residentsTable)
          .values({
            firstName: secFirstName!,
            lastName: secLastName ?? "",
            unitNumber: secAddress ?? address,
            address: secAddress ?? address,
            email: secEmail!,
            phone: secPhone ?? "",
            role: "resident",
            source: "resisync",
            syncStatus: "pending",
            selfRegistered: true,
          })
          .returning({ id: residentsTable.id });
        secResidentId = secResident?.id;
        if (secResident) await applyResidentDefaults(tx, secResident.id);
      }

      return { residentId: resident.id, secResidentId };
    });

    req.log.info(result, "Resident self-registration submitted");
    res.status(201).json({ ok: true });
  } catch (err) {
    if (err instanceof ResidentIdentityConflictError || err instanceof VehiclePlateConflictError) {
      if (err instanceof VehiclePlateConflictError) {
        res.status(409).json(redactedVehiclePlateConflictResponse());
        return;
      }
      res.status(409).json({ code: err.code, error: err.message });
      return;
    }
    req.log.error({ err }, "Resident self-registration failed");
    res.status(500).json({ error: "Registration failed. Please try again." });
  }
});

// POST /auth/pool-registration — public pool access registration form
router.post("/auth/pool-registration", async (req, res): Promise<void> => {
  const body = req.body as Record<string, unknown>;

  const str = (key: string) =>
    typeof body[key] === "string" ? (body[key] as string).trim() : "";

  const name = str("name");
  const streetAddress = str("streetAddress");
  const email1 = str("email1");

  if (!name || !streetAddress || !email1) {
    res.status(400).json({ error: "Name, street address, and email are required" });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email1)) {
    res.status(400).json({ error: "Invalid email address" });
    return;
  }

  const applicantType = str("applicantType") || "resident";
  if (!["resident", "tenant", "guest"].includes(applicantType)) {
    res.status(400).json({ error: "Invalid applicant type" });
    return;
  }

  const waiverSignature = typeof body["waiverSignature"] === "string" ? body["waiverSignature"] : null;

  const [registration] = await db
    .insert(poolRegistrationsTable)
    .values({
      name,
      cellPhone: str("cellPhone") || null,
      spouseName: str("spouseName") || null,
      spouseCellPhone: str("spouseCellPhone") || null,
      streetAddress,
      otherPhone: str("otherPhone") || null,
      email1,
      email2: str("email2") || null,
      applicantType,
      waiverSignature,
      waiverSignedName: str("waiverSignedName") || null,
      waiverSignedDate: str("waiverSignedDate") || null,
      waiverSignedAddress: str("waiverSignedAddress") || null,
      waiverMinorNames: str("waiverMinorNames") || null,
      waiverMinorRelationship: str("waiverMinorRelationship") || null,
      waiverInitials: str("waiverInitials") || null,
      waiverInPerson: body["waiverInPerson"] === true,
      waiverWitnessName: str("waiverWitnessName") || null,
      waiverWitnessTitle: str("waiverWitnessTitle") || null,
    })
    .returning({ id: poolRegistrationsTable.id });

  if (registration) {
    const persons = Array.isArray(body["poolPersons"])
      ? (body["poolPersons"] as Array<{ name?: string; relationship?: string; age?: string }>)
      : [];
    const validPersons = persons.filter((p) => p.name?.trim());
    if (validPersons.length > 0) {
      await db.insert(poolAccessPersonsTable).values(
        validPersons.map((p) => ({
          poolRegistrationId: registration.id,
          name: (p.name ?? "").trim(),
          relationship: p.relationship?.trim() ?? null,
          age: p.age?.trim() ?? null,
        })),
      );
    }
  }

  req.log.info({ registrationId: registration?.id }, "Pool access registration submitted");
  res.status(201).json({ ok: true });
});

// GET /auth/pool-registrations — staff: list all pool access registrations
router.get("/auth/pool-registrations", requireStaff, async (_req, res): Promise<void> => {
  const registrations = await db
    .select()
    .from(poolRegistrationsTable)
    .orderBy(poolRegistrationsTable.createdAt);

  const persons = await db
    .select()
    .from(poolAccessPersonsTable)
    .orderBy(poolAccessPersonsTable.poolRegistrationId, poolAccessPersonsTable.id);

  const personsByReg = persons.reduce<Record<number, typeof persons>>((acc, p) => {
    (acc[p.poolRegistrationId] ??= []).push(p);
    return acc;
  }, {});

  res.json(registrations.map((r) => ({ ...r, persons: personsByReg[r.id] ?? [] })));
});

// PUT /auth/pool-registrations/:id — staff: update a pool registration
router.put("/auth/pool-registrations/:id", requireStaff, async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid registration ID" });
    return;
  }

  const body = req.body as Record<string, unknown>;
  const str = (key: string) =>
    typeof body[key] === "string" ? (body[key] as string).trim() : "";

  const name = str("name");
  const streetAddress = str("streetAddress");
  const email1 = str("email1");

  if (!name || !streetAddress || !email1) {
    res.status(400).json({ error: "Name, street address, and email are required" });
    return;
  }

  const applicantType = str("applicantType") || "resident";
  if (!["resident", "tenant", "guest"].includes(applicantType)) {
    res.status(400).json({ error: "Invalid applicant type" });
    return;
  }

  const [registration] = await db
    .update(poolRegistrationsTable)
    .set({
      name,
      cellPhone: str("cellPhone") || null,
      spouseName: str("spouseName") || null,
      spouseCellPhone: str("spouseCellPhone") || null,
      streetAddress,
      otherPhone: str("otherPhone") || null,
      email1,
      email2: str("email2") || null,
      applicantType,
    })
    .where(eq(poolRegistrationsTable.id, id))
    .returning({ id: poolRegistrationsTable.id });

  if (!registration) {
    res.status(404).json({ error: "Registration not found" });
    return;
  }

  await db.delete(poolAccessPersonsTable).where(eq(poolAccessPersonsTable.poolRegistrationId, id));

  const persons = Array.isArray(body["poolPersons"])
    ? (body["poolPersons"] as Array<{ name?: string; relationship?: string; age?: string }>)
    : [];
  const validPersons = persons.filter((p) => p.name?.trim());
  if (validPersons.length > 0) {
    await db.insert(poolAccessPersonsTable).values(
      validPersons.map((p) => ({
        poolRegistrationId: id,
        name: (p.name ?? "").trim(),
        relationship: p.relationship?.trim() ?? null,
        age: p.age?.trim() ?? null,
      })),
    );
  }

  req.log.info({ registrationId: id }, "Pool registration updated");
  res.json({ ok: true });
});

// DELETE /auth/pool-registrations/:id — staff: delete a pool registration
router.delete("/auth/pool-registrations/:id", requireStaff, async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid registration ID" });
    return;
  }

  const [deleted] = await db
    .delete(poolRegistrationsTable)
    .where(eq(poolRegistrationsTable.id, id))
    .returning({ id: poolRegistrationsTable.id });

  if (!deleted) {
    res.status(404).json({ error: "Registration not found" });
    return;
  }

  req.log.info({ registrationId: id }, "Pool registration deleted");
  res.status(204).send();
});

// POST /auth/tenants/register — public tenant self-registration (multipart/form-data)
router.post(
  "/auth/tenants/register",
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
  const body = req.body as Record<string, unknown>;

  const str = (key: string) =>
    typeof body[key] === "string" ? (body[key] as string).trim() : "";

  const firstName = toTitleCase(str("firstName"));
  const lastName = toTitleCase(str("lastName"));
  const address = str("address");
  const propertyAddress = str("propertyAddress") || null;
  const email = toLowerEmail(str("email"));
  const phone = str("phone");

  if (!firstName || !lastName || !address || !email || !phone) {
    res.status(400).json({ error: "All required fields must be provided" });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: "Invalid email address" });
    return;
  }

  const [existing] = await db
    .select({ id: residentsTable.id })
    .from(residentsTable)
    .where(eq(residentsTable.email, email))
    .limit(1);
  if (existing) {
    res.status(409).json({ code: "RESIDENT_EMAIL_EXISTS", error: "An account with this email already exists" });
    return;
  }

  if (!req.file) {
    res.status(400).json({ error: "Lease document is required — please attach a PDF or image of your lease agreement" });
    return;
  }

  let leaseDocumentPath: string;
  let leaseDocumentOriginalName: string;

  // Parse secondary contact from FormData fields
  const secFirstName = str("secFirstName") ? toTitleCase(str("secFirstName")) : null;
  const secLastName = str("secLastName") ? toTitleCase(str("secLastName")) : null;
  const secAddress = str("secAddress") || null;
  const secEmail = str("secEmail") ? toLowerEmail(str("secEmail")) : null;
  const secPhone = str("secPhone") || null;

  // Parse vehicles from JSON string in FormData
  let vehiclesInput: VehicleInput[] = [];
  const vehiclesJson = str("vehicles");
  if (vehiclesJson) {
    try {
      const parsed: unknown = JSON.parse(vehiclesJson);
      if (Array.isArray(parsed)) vehiclesInput = parsed as VehicleInput[];
    } catch { /* ignore malformed JSON */ }
  }

  try {
    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: residentsTable.id })
        .from(residentsTable)
        .where(eq(residentsTable.email, email))
        .limit(1);
      if (existing) {
        throw new ResidentIdentityConflictError(
          "RESIDENT_EMAIL_EXISTS",
          "An account with this email already exists",
        );
      }
      if (secEmail) {
        const [secExisting] = await tx
          .select({ id: residentsTable.id })
          .from(residentsTable)
          .where(eq(residentsTable.email, secEmail))
          .limit(1);
        if (secExisting) {
          throw new ResidentIdentityConflictError(
            "RESIDENT_SECONDARY_EMAIL_EXISTS",
            "An account with the secondary contact email already exists",
          );
        }
      }
      await assertResidentIdentityAvailable(tx, [{
        firstName,
        lastName,
        address: propertyAddress ?? address,
        email,
        phone,
        role: "resident",
      }]);

      const result = await uploadLeaseDocument(
        req.file!.buffer,
        req.file!.mimetype,
        req.file!.originalname,
      );
      leaseDocumentPath = result.storagePath;
      leaseDocumentOriginalName = result.originalName;

      const [resident] = await tx
        .insert(residentsTable)
        .values({
          firstName,
          lastName,
          unitNumber: propertyAddress ?? address,
          address,
          email,
          phone,
          role: "resident",
          residentType: "tenant",
          source: "resisync",
          syncStatus: "not_synced",
          selfRegistered: true,
          secFirstName,
          secLastName,
          secAddress,
          secEmail,
          secPhone,
        })
        .returning({ id: residentsTable.id });

      await tx.insert(tenantRegistrationsTable).values({
        residentId: resident!.id,
        landlordName: str("landlordName") || null,
        landlordPhone: str("landlordPhone") || null,
        landlordEmail: str("landlordEmail") || null,
        propertyAddress: propertyAddress ?? address,
        leaseStart: str("leaseStart") || null,
        leaseEnd: str("leaseEnd") || null,
        notes: str("notes") || null,
        status: "pending_review",
        leaseDocumentPath,
        leaseDocumentOriginalName,
      });

      // Insert vehicles if provided
      const validVehicles = vehiclesInput.filter((v) => v.licensePlate?.trim());
      if (validVehicles.length > 0) {
        for (const [i, v] of validVehicles.entries()) {
          const normalized = normalizeVehiclePlate(v.licensePlate ?? "");
          await assertVehiclePlateAvailable(tx, normalized.licensePlate);
          await tx.insert(vehiclesTable).values({
            residentId: resident!.id,
            licensePlate: normalized.licensePlate,
            make: v.make?.trim() ?? null,
            model: v.model?.trim() ?? null,
            color: v.color?.trim() ?? null,
            year: v.year?.trim() ?? null,
            rfidTag: v.rfidTag?.trim() ?? null,
            nfcCard: v.nfcCard?.trim() ?? null,
            isPrimary: i === 0,
          });
        }
      }

      req.log.info({ residentId: resident!.id, vehicleCount: validVehicles.length }, "Tenant self-registration submitted");
    });

    res.status(201).json({ ok: true });
  } catch (err) {
    if (err instanceof ResidentIdentityConflictError || err instanceof VehiclePlateConflictError) {
      if (err instanceof VehiclePlateConflictError) {
        res.status(409).json(redactedVehiclePlateConflictResponse());
        return;
      }
      res.status(409).json({ code: err.code, error: err.message });
      return;
    }
    req.log.error({ err }, "Tenant self-registration failed");
    res.status(500).json({ error: "Registration failed. Please try again." });
  }
});

// GET /auth/setup-needed — is first-run setup required?
router.get("/auth/setup-needed", async (_req, res): Promise<void> => {
  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(usersTable);
  res.json({ setupNeeded: count === 0 });
});

// POST /auth/setup — create the first staff account (only when no users exist)
router.post("/auth/setup", async (req, res): Promise<void> => {
  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(usersTable);
  if (count > 0) {
    res.status(409).json({ error: "Setup already completed" });
    return;
  }

  const parsed = RunSetupBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { username, password, displayName } = parsed.data;
  if (username.length < 3) {
    res.status(400).json({ error: "Username must be at least 3 characters" });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }
  if (!displayName.trim()) {
    res.status(400).json({ error: "Display name is required" });
    return;
  }

  const passwordHash = await hashPassword(password);
  const user = await db.transaction(async (tx) => {
    // The first check is only a fast rejection. Serialize the authoritative
    // empty-table check with the insert so concurrent setup requests cannot
    // create multiple initial accounts.
    await tx.execute(sql`LOCK TABLE ${usersTable} IN EXCLUSIVE MODE`);
    const [{ count: currentCount }] = await tx.select({ count: sql<number>`COUNT(*)::int` }).from(usersTable);
    if (currentCount > 0) return null;
    const [created] = await tx.insert(usersTable)
      .values({ username, passwordHash, role: "staff", displayName }).returning();
    return created;
  });
  if (!user) {
    res.status(409).json({ error: "Setup already completed" });
    return;
  }

  const token = createToken(user);
  res.cookie(COOKIE_NAME, token, cookieOpts(TOKEN_EXPIRY_MS));
  req.log.info({ userId: user.id }, "First admin account created via setup");
  res.status(201).json({
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    isAdmin: isBuiltinAdmin({ userId: user.id, username: user.username, role: user.role }),
  });
});

// POST /auth/login
router.post("/auth/login", async (req, res): Promise<void> => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Username and password required" });
    return;
  }

  const { username, password } = parsed.data;
  if (!username || !password) {
    res.status(400).json({ error: "Username and password required" });
    return;
  }

  const [user] = await db
    .select()
    .from(usersTable)
    .where(sql`lower(${usersTable.username}) = lower(${username})`);

  if (!user || !user.isActive) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }

  await db
    .update(usersTable)
    .set({ lastLoginAt: new Date() })
    .where(eq(usersTable.id, user.id));

  const token = createToken(user);
  res.cookie(COOKIE_NAME, token, cookieOpts(TOKEN_EXPIRY_MS));
  req.log.info({ userId: user.id, role: user.role }, "User logged in");
  res.json({
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    isAdmin: isBuiltinAdmin({ userId: user.id, username: user.username, role: user.role }),
  });
});

// POST /auth/logout
router.post("/auth/logout", (_req, res): void => {
  res.clearCookie(COOKIE_NAME);
  res.json({ ok: true });
});

// GET /auth/me
router.get("/auth/me", requireAuth, (req, res): void => {
  res.setHeader("Cache-Control", "no-store");
  const u = req.authUser!;
  res.json({
    userId: u.userId,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    isAdmin: isBuiltinAdmin(u),
  });
});

// ─── User management (staff only) ─────────────────────────────────────────────

const userSelectCols = {
  id: usersTable.id,
  username: usersTable.username,
  displayName: usersTable.displayName,
  role: usersTable.role,
  isActive: usersTable.isActive,
  lastLoginAt: usersTable.lastLoginAt,
  createdAt: usersTable.createdAt,
} as const;

// GET /auth/users
router.get("/auth/users", requireStaff, async (_req, res): Promise<void> => {
  const users = await db
    .select(userSelectCols)
    .from(usersTable)
    .orderBy(usersTable.createdAt);
  res.json(users);
});

// POST /auth/users
router.post("/auth/users", requireStaff, async (req, res): Promise<void> => {
  const parsed = CreatePortalUserBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { username, password, displayName, role } = parsed.data;
  if (username.length < 3) {
    res.status(400).json({ error: "Username must be at least 3 characters" });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }

  const [existing] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(sql`lower(${usersTable.username}) = lower(${username})`);
  if (existing) {
    res.status(409).json({ error: "Username already exists" });
    return;
  }

  const passwordHash = await hashPassword(password);
  const [user] = await db
    .insert(usersTable)
    .values({ username, passwordHash, role, displayName })
    .returning(userSelectCols);

  res.status(201).json(user);
});

// PATCH /auth/users/:id
router.patch("/auth/users/:id", requireStaff, async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid user ID" });
    return;
  }

  const parsed = UpdatePortalUserBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { password, displayName, isActive } = parsed.data;
  if (isActive === false && id === req.authUser?.userId && isBuiltinAdmin(req.authUser)) {
    res.status(409).json({ error: "The built-in administrator cannot be deactivated" });
    return;
  }
  if (password === undefined && displayName === undefined && isActive === undefined) {
    res.status(400).json({ error: "At least one field required" });
    return;
  }
  if (password !== undefined && password.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }

  // Guard: prevent deactivating the last active staff account
  if (isActive === false) {
    const [target] = await db
      .select({ role: usersTable.role })
      .from(usersTable)
      .where(eq(usersTable.id, id));
    if (target?.role === "staff") {
      const [{ count }] = await db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(usersTable)
        .where(and(eq(usersTable.role, "staff"), eq(usersTable.isActive, true)));
      if (count <= 1) {
        res.status(409).json({ error: "Cannot deactivate the last active staff account" });
        return;
      }
    }
  }

  const update: Record<string, unknown> = {};
  if (password) update["passwordHash"] = await hashPassword(password);
  if (displayName !== undefined) update["displayName"] = displayName;
  if (isActive !== undefined) update["isActive"] = isActive;

  const [user] = await db
    .update(usersTable)
    .set(update)
    .where(eq(usersTable.id, id))
    .returning(userSelectCols);

  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  res.json(user);
});

// DELETE /auth/users/:id
router.delete("/auth/users/:id", requireStaff, async (req, res): Promise<void> => {
  const id = Number(req.params["id"]);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid user ID" });
    return;
  }
  if (id === req.authUser?.userId && isBuiltinAdmin(req.authUser)) {
    res.status(409).json({ error: "The built-in administrator cannot be deleted" });
    return;
  }

  // Guard: prevent deleting the last active staff account
  const [target] = await db
    .select({ role: usersTable.role, isActive: usersTable.isActive })
    .from(usersTable)
    .where(eq(usersTable.id, id));
  if (target?.role === "staff" && target.isActive) {
    const [{ count }] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(usersTable)
      .where(and(eq(usersTable.role, "staff"), eq(usersTable.isActive, true)));
    if (count <= 1) {
      res.status(409).json({ error: "Cannot delete the last active staff account" });
      return;
    }
  }

  const [deleted] = await db
    .delete(usersTable)
    .where(eq(usersTable.id, id))
    .returning({ id: usersTable.id });

  if (!deleted) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  res.status(204).send();
});

// POST /auth/tenants/renew — public: existing tenant submits a new lease for renewal
router.post(
  "/auth/tenants/renew",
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
    const body = req.body as Record<string, unknown>;
    const email =
      typeof body["email"] === "string" ? body["email"].trim().toLowerCase() : "";
    const unitNumber =
      typeof body["address"] === "string" ? body["address"].trim() :
      typeof body["unitNumber"] === "string" ? body["unitNumber"].trim() : "";

    if (!email) {
      res.status(400).json({ error: "email is required" });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: "Invalid email address" });
      return;
    }
    if (!unitNumber) {
      res.status(400).json({ error: "address is required" });
      return;
    }
    if (!req.file) {
      res.status(400).json({
        error:
          "Lease document is required — please attach a PDF or image of your new lease agreement",
      });
      return;
    }

    const [resident] = await db
      .select({
        id: residentsTable.id,
        unitNumber: residentsTable.unitNumber,
        firstName: residentsTable.firstName,
        lastName: residentsTable.lastName,
        residentType: residentsTable.residentType,
        archivedAt: residentsTable.archivedAt,
      })
      .from(residentsTable)
      .where(eq(residentsTable.email, email))
      .limit(1);

    if (!resident) {
      res
        .status(404)
        .json({ error: "No account found with this email address. Please contact the HOA office." });
      return;
    }
    if (resident.residentType !== "tenant") {
      res
        .status(400)
        .json({ error: "This email is not registered as a tenant. Please contact the HOA office." });
      return;
    }
    if (resident.archivedAt) {
      res.status(400).json({ error: "This account is no longer active. Please contact the HOA office." });
      return;
    }
    if ((resident.unitNumber ?? "").trim().toLowerCase() !== unitNumber.toLowerCase()) {
      res
        .status(400)
        .json({ error: "Address does not match our records. Please contact the HOA office." });
      return;
    }

    let leaseDocumentPath: string;
    let leaseDocumentOriginalName: string;

    try {
      const result = await uploadLeaseDocument(
        req.file.buffer,
        req.file.mimetype,
        req.file.originalname,
      );
      leaseDocumentPath = result.storagePath;
      leaseDocumentOriginalName = result.originalName;
    } catch (uploadErr) {
      req.log.error({ err: uploadErr }, "Lease renewal document upload failed");
      res.status(500).json({ error: "Failed to upload lease document. Please try again." });
      return;
    }

    try {
      await db.transaction(async (tx) => {
        await tx
          .update(tenantRegistrationsTable)
          .set({ isLatest: false })
          .where(eq(tenantRegistrationsTable.residentId, resident.id));

        await tx.insert(tenantRegistrationsTable).values({
          residentId: resident.id,
          status: "pending_review",
          leaseDocumentPath,
          leaseDocumentOriginalName,
          isLatest: true,
        });
      });

      req.log.info({ residentId: resident.id }, "Tenant lease renewal submitted");
      res.status(201).json({ ok: true });

      // Send confirmation email (non-blocking — failure doesn't affect the response)
      sendRenewalConfirmationEmail({
        to: email,
        name: `${resident.firstName} ${resident.lastName}`,
      }).catch((err: unknown) =>
        req.log.warn({ err }, "Tenant renewal: confirmation email failed"),
      );
    } catch (err) {
      req.log.error({ err }, "Tenant lease renewal failed");
      res.status(500).json({ error: "Renewal submission failed. Please try again." });
    }
  },
);

export default router;
