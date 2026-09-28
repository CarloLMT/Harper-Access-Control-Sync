import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
export { requireAdmin, adminManagementGuard } from "./admin";
import {
  verifyToken,
  COOKIE_NAME,
  type TokenPayload,
} from "../lib/auth-utils";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: TokenPayload;
    }
  }
}

/**
 * Attach authUser to req if a valid token cookie exists. Does not block.
 * - Validates token signature and expiry.
 * - Re-checks the DB on every request so deactivated accounts are blocked immediately.
 * - Cookies are issued only by explicit login/setup. Background responses must
 *   never overwrite a newer login or resurrect a cookie after logout.
 */
export async function attachUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  // API payloads may vary by principal even at the same URL (e.g. site lookups).
  res.setHeader("Cache-Control", "no-store");
  const raw = req.cookies as Record<string, string | undefined>;
  const token = raw[COOKIE_NAME];
  if (token) {
    const payload = verifyToken(token);
    if (payload) {
      // Re-validate against DB so deactivated / role-changed accounts are blocked immediately
      const [dbUser] = await db
        .select({ isActive: usersTable.isActive, role: usersTable.role, username: usersTable.username, displayName: usersTable.displayName })
        .from(usersTable)
        .where(eq(usersTable.id, payload.userId));

      if (dbUser?.isActive) {
        // Use DB role in case it was changed after the token was issued
        req.authUser = { ...payload, role: dbUser.role, username: dbUser.username, displayName: dbUser.displayName };

      }
      // If dbUser is missing or isActive=false, authUser stays undefined → 401 on protected routes
    }
  }
  next();
}

/** Require any authenticated user (staff or board). */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  next();
}

/** Require staff role. */
export function requireStaff(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (req.authUser.role !== "staff") {
    res.status(403).json({ error: "Staff access required" });
    return;
  }
  next();
}
