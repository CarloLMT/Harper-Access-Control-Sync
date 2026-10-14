/** A confirmed duplicate response is not a transport failure or a usable ID. */
export class UnifiAccountConflictError extends Error {
  constructor() {
    super("UNIFI_ACCOUNT_CONFLICT: Console reports an existing account; reconcile identity before updating.");
    this.name = "UnifiAccountConflictError";
  }
}

export function isUnifiAccountConflict(code: unknown): boolean {
  return code === "CODE_ADMIN_EMAIL_EXIST";
}
