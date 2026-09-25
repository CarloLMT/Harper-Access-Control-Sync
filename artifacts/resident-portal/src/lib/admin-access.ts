export const adminPaths = [
  "/access-policies", "/sync", "/east-gate-catch-up", "/plate-push",
  "/intercom-sync", "/reports", "/duplicates", "/audit", "/tickets",
  "/pool-registrations", "/tenants", "/import", "/bridge-setup", "/backups", "/users",
] as const;

export function isAdminPath(path: string): boolean {
  const normalized = path.toLowerCase().split("?")[0];
  return adminPaths.some(base => normalized === base || normalized.startsWith(`${base}/`));
}

export function canAccessPath(user: { isAdmin?: boolean } | null, path: string): boolean {
  return !isAdminPath(path) || user?.isAdmin === true;
}