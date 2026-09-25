import type { Request, Response, NextFunction } from "express";
import { isBuiltinAdmin, requiresAdmin } from "../lib/admin-access";

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (!isBuiltinAdmin(req.authUser)) {
    res.status(403).json({ error: "Built-in administrator access required" });
    return;
  }
  next();
}

export function adminManagementGuard(req: Request, res: Response, next: NextFunction): void {
  if (requiresAdmin(req.method, req.path)) requireAdmin(req, res, next);
  else next();
}