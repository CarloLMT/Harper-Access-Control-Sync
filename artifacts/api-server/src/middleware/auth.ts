import type { Request, Response, NextFunction } from "express";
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
 * Implements rolling inactivity timeout: every authenticated request issues a
 * fresh token, resetting the 8-hour inactivity window.
 */
export function attachUser(req: Request, res: Response, next: NextFunction): void {
  const raw = req.cookies as Record<string, string | undefined>;
  const token = raw[COOKIE_NAME];
  if (token) {
    const payload = verifyToken(token);
    if (payload) {
      req.authUser = payload;
      // Roll the session: issue a new token so the 8h window resets on activity
      const refreshed = createToken({
        id: payload.userId,
        role: payload.role,
        username: payload.username,
        displayName: payload.displayName,
      });
      res.cookie(COOKIE_NAME, refreshed, cookieOpts(TOKEN_EXPIRY_MS));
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
