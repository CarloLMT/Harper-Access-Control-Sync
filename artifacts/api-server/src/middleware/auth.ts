import type { Request, Response, NextFunction } from "express";
import { verifyToken, COOKIE_NAME, type TokenPayload } from "../lib/auth-utils";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: TokenPayload;
    }
  }
}

/** Attach authUser to req if a valid token cookie exists. Does not block. */
export function attachUser(req: Request, _res: Response, next: NextFunction): void {
  const raw = req.cookies as Record<string, string | undefined>;
  const token = raw[COOKIE_NAME];
  if (token) {
    const payload = verifyToken(token);
    if (payload) req.authUser = payload;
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
