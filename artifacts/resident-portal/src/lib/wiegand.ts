/**
 * Converts a Texas EZ-TAG sticker number to Wiegand 26-bit hex for UniFi Access.
 *
 * Format: [ALPHA_PREFIX][3-digit facility code][5-digit card number]
 * Example: "HCTR11342201" → facility=113, card=42201 → "00:E3:49:B3"
 *
 * UniFi Access reads the EZ-TAG RFID reader output in raw Wiegand 26-bit hex.
 * The credential NFC token stored in UniFi must match this computed value.
 */
export function ezTagToWiegand26Hex(ezTagNumber: string): string | null {
  const numericPart = ezTagNumber.replace(/^[A-Za-z\s-]+/, "").replace(/\D/g, "");
  if (!numericPart || numericPart.length < 6) return null;

  const padded = numericPart.padStart(8, "0");

  const facilityCode = parseInt(padded.slice(0, 3), 10);
  const cardNumber = parseInt(padded.slice(3), 10);

  if (isNaN(facilityCode) || isNaN(cardNumber) || facilityCode > 255 || cardNumber > 65535) {
    return null;
  }

  const popcount = (n: number): number => {
    let c = 0;
    let x = n >>> 0;
    while (x) { c += x & 1; x >>>= 1; }
    return c;
  };

  const evenParityBit = popcount((facilityCode << 4) | (cardNumber >> 12)) % 2 !== 0 ? 1 : 0;
  const oddParityBit = popcount(cardNumber & 0xfff) % 2 === 0 ? 1 : 0;

  const w26 = ((evenParityBit << 25) | (facilityCode << 17) | (cardNumber << 1) | oddParityBit) >>> 0;

  return [24, 16, 8, 0]
    .map((shift) => ((w26 >> shift) & 0xff).toString(16).padStart(2, "0").toUpperCase())
    .join(":");
}

export function wiegandLabel(hex: string): string {
  return `Wiegand 26-bit: ${hex}`;
}
