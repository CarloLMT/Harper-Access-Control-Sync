import { Router, type IRouter } from "express";
import { and, eq, sql } from "drizzle-orm";
import {
  RunSetupBody,
  LoginBody,
  CreatePortalUserBody,
  UpdatePortalUserBody,
} from "@workspace/api-zod";
import { db, usersTable, residentsTable } from "@workspace/db";
import {
  hashPassword,
  verifyPassword,
  createToken,
  COOKIE_NAME,
  TOKEN_EXPIRY_MS,
} from "../lib/auth-utils";
import { requireAuth, requireStaff } from "../middleware/auth";

const router: IRouter = Router();

function cookieOpts(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env["NODE_ENV"] === "production",
    maxAge,
  };
}

// ─── Public endpoints ──────────────────────────────────────────────────────────

// POST /auth/residents/register — public self-registration for community members
router.post("/auth/residents/register", async (req, res): Promise<void> => {
  const body = req.body as Record<string, unknown>;
  const firstName = typeof body["firstName"] === "string" ? body["firstName"].trim() : "";
  const lastName = typeof body["lastName"] === "string" ? body["lastName"].trim() : "";
  const unitNumber = typeof body["unitNumber"] === "string" ? body["unitNumber"].trim() : "";
  const address = typeof body["address"] === "string" ? body["address"].trim() : "";
  const email = typeof body["email"] === "string" ? body["email"].trim() : "";
  const phone = typeof body["phone"] === "string" ? body["phone"].trim() : "";

  if (!firstName || !lastName || !unitNumber || !email || !phone) {
    res.status(400).json({ error: "All required fields must be provided" });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: "Invalid email address" });
    return;
  }

  const [resident] = await db
    .insert(residentsTable)
    .values({
      firstName,
      lastName,
      unitNumber,
      address: address ?? "",
      email,
      phone,
      role: "resident",
      source: "resisync",
      syncStatus: "not_synced",
    })
    .returning({ id: residentsTable.id });

  req.log.info({ residentId: resident?.id, unitNumber }, "Resident self-registration submitted");
  res.status(201).json({ ok: true });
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
  const [user] = await db
    .insert(usersTable)
    .values({ username, passwordHash, role: "staff", displayName })
    .returning();

  const token = createToken(user);
  res.cookie(COOKIE_NAME, token, cookieOpts(TOKEN_EXPIRY_MS));
  req.log.info({ userId: user.id }, "First admin account created via setup");
  res.status(201).json({
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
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
    .where(eq(usersTable.username, username));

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
  });
});

// POST /auth/logout
router.post("/auth/logout", (_req, res): void => {
  res.clearCookie(COOKIE_NAME);
  res.json({ ok: true });
});

// GET /auth/me
router.get("/auth/me", requireAuth, (req, res): void => {
  const u = req.authUser!;
  res.json({
    userId: u.userId,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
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
    .where(eq(usersTable.username, username));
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

export default router;
