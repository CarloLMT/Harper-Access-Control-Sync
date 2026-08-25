/**
 * Converts a Texas state prefix mistakenly included in a license plate field
 * so UniFi receives only the actual plate number.
 *
 * Only a delimited prefix is recognized. A valid plate such as "TXC8487" is
 * intentionally left unchanged; "TX-C8487" and "TX C8487" are normalized.
 */
export function normalizeVehiclePlate(
  rawLicensePlate: string,
): { licensePlate: string; normalizedTexasPrefix: boolean } {
  const licensePlate = rawLicensePlate.trim().toUpperCase();
  const texasPrefix = licensePlate.match(/^TX(?:\s*-\s*|\s+)(.+)$/i);

  if (!texasPrefix?.[1]?.trim()) {
    return { licensePlate, normalizedTexasPrefix: false };
  }

  return {
    licensePlate: texasPrefix[1].trim(),
    normalizedTexasPrefix: true,
  };
}