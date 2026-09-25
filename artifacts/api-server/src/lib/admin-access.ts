/** Deployment-owned identity, verified in both databases; never inferred from a role or display name. */
export function isBuiltinAdmin(user: { userId: number; username: string; role: string } | null | undefined): boolean {
  const id = process.env["PORTAL_ADMIN_USER_ID"];
  const username = process.env["PORTAL_ADMIN_USERNAME"];
  return !!user && !!id && /^[1-9]\d*$/.test(id) && !!username
    && user.userId === Number(id) && user.username === username && user.role === "staff";
}

/** Paths are relative to /api. Basic resident operations remain staff-accessible. */
export function requiresAdmin(method: string, path: string): boolean {
  const p = path.toLowerCase().replace(/\/+$/, "");
  if (/^\/(sync|plate-push|reports|duplicates|activity|tickets|tenants|import|backup|events|admin)(\/|$)/.test(p)) return true;
  if (/^\/auth\/(users|pool-registrations)(\/|$)/.test(p)) return true;
  if (/^\/(sites|groups|access-policies)(\/|$)/.test(p)) {
    // Only the shared lookup lists; detail and management endpoints are private.
    return !((method === "GET" || method === "HEAD") && /^\/(sites|groups|access-policies)$/.test(p));
  }
  return /^\/residents\/(dedup-policies|bulk-remove-policies|bulk-assign-policies|bulk-assign-groups)(\/|$)/.test(p);
}