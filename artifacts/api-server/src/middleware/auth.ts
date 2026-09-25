import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
export { requireAdmin, adminManagementGuard } from "./admin";
import {
  verifyToken,
  createToken,
  COOKIE_NAME,
  TOKEN_EXPIRY_MS,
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

function cookieOpts(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env["NODE_ENV"] === "production",
    maxAge,
  };
}

/**
 * Attach authUser to req if a valid token cookie exists. Does not block.
 * - Validates token signature and expiry.
 * - Re-checks the DB on every request so deactivated accounts are blocked immediately.
 * - Implements rolling inactivity timeout: issues a fresh token on each request,
 *   resetting the 8-hour idle window.
 */
export async function attachUser(req: Request, res: Response, next: NextFunction): Promise<void> {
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

        // Roll the session: issue a new token so the 8h window resets on activity
        const refreshed = createToken({
          id: payload.userId,
          role: dbUser.role,
          username: dbUser.username,
          displayName: dbUser.displayName,
        });
        res.cookie(COOKIE_NAME, refreshed, cookieOpts(TOKEN_EXPIRY_MS));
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
