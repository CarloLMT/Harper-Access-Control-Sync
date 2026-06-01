/**
 * Normalizes a name string to Title Case.
 * "JUAN DELA CRUZ" → "Juan Dela Cruz"
 */
export function toTitleCase(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/(?:^|\s|-)\S/g, (c) => c.toUpperCase());
}

/**
 * Normalizes an email to lowercase.
 * "JOHNDOE@EMAIL.COM" → "johndoe@email.com"
 */
export function toLowerEmail(value: string | null | undefined): string {
  if (!value) return "";
  return value.trim().toLowerCase();
}

/**
 * Apply name + email normalization to a resident-shaped object.
 * Only normalizes keys that are present (partial-safe for PATCH).
 */
export function normalizeResidentFields<T extends Record<string, unknown>>(data: T): T {
  const out = { ...data };
  const nameKeys = ["firstName", "lastName", "secFirstName", "secLastName"] as const;
  const emailKeys = ["email", "secEmail"] as const;
  for (const k of nameKeys) {
    if (k in out && typeof out[k] === "string") {
      out[k] = toTitleCase(out[k] as string) as T[typeof k];
    }
  }
  for (const k of emailKeys) {
    if (k in out && typeof out[k] === "string") {
      out[k] = toLowerEmail(out[k] as string) as T[typeof k];
    }
  }
  return out;
}
