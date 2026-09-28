/** Invalid or missing timestamps never authorize a reviewed write. */
export function isFutureExpiry(expiresAt: string | null | undefined, now = Date.now()): boolean {
  const expiry = Date.parse(expiresAt ?? "");
  return Number.isFinite(expiry) && expiry > now;
}

export function retainVisibleSelection<T>(selected: Set<T>, visible: T[]): Set<T> {
  const valid = new Set(visible);
  const next = new Set([...selected].filter(id => valid.has(id)));
  return next.size === selected.size ? selected : next;
}