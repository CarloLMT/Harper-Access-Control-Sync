/**
 * Converts a Texas state prefix mistakenly included in a license plate field
 * into the separate state value expected by ResiSync and UniFi.
 *
 * Only a delimited prefix is recognized. A valid plate such as "TXC8487" is
 * intentionally left unchanged; "TX-C8487" and "TX C8487" are normalized.
 */
export function normalizeVehiclePlate(
  rawLicensePlate: string,
  rawState?: string | null,
): { licensePlate: string; state: string | null; normalizedTexasPrefix: boolean } {
  const licensePlate = rawLicensePlate.trim().toUpperCase();
  const state = rawState?.trim().toUpperCase() || null;
  const texasPrefix = licensePlate.match(/^TX(?:\s*-\s*|\s+)(.+)$/i);

  if (!texasPrefix?.[1]?.trim()) {
    return { licensePlate, state, normalizedTexasPrefix: false };
  }

  return {
    licensePlate: texasPrefix[1].trim(),
    state: "TX",
    normalizedTexasPrefix: true,
  };
}