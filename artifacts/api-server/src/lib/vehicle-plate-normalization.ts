/**
 * Removes whitespace and hyphens from a license plate so UniFi LPR receives
 * the compact value emitted by the camera. Also converts a Texas state prefix
 * mistakenly included in the plate field.
 *
 * Only a delimited prefix is recognized. A valid plate such as "TXC8487" is
 * intentionally left unchanged; "TX-C8487" and "TX C8487" are normalized.
 */
export function removeVehiclePlateFormatting(rawLicensePlate: string): string {
  return rawLicensePlate.replace(/[\s-]+/g, "");
}

export function normalizeVehiclePlate(
  rawLicensePlate: string,
): { licensePlate: string; normalizedTexasPrefix: boolean } {
  const upperPlate = rawLicensePlate.trim().toUpperCase();
  const texasPrefix = upperPlate.match(/^TX(?:\s*-\s*|\s+)(.+)$/i);
  const plateWithoutTexasPrefix = texasPrefix?.[1]?.trim() || upperPlate;

  return {
    licensePlate: removeVehiclePlateFormatting(plateWithoutTexasPrefix),
    normalizedTexasPrefix: Boolean(texasPrefix?.[1]?.trim()),
  };
}