import { createHmac, scrypt, randomBytes, timingSafeEqual } from "crypto";
import { promisify } from "util";

const scryptAsync = promisify(scrypt);

const SECRET =
  process.env["SESSION_SECRET"] ??
  (() => {
    throw new Error("SESSION_SECRET environment variable is required");
  })();

export const COOKIE_NAME = "hp_auth";
export const TOKEN_EXPIRY_MS = 8 * 60 * 60 * 1000; // 8 hours

// ─── Password hashing (scrypt) ────────────────────────────────────────────────

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const hash = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${hash.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const hashBuffer = Buffer.from(hash, "hex");
  const derivedHash = (await scryptAsync(password, salt, 64)) as Buffer;
  try {
    return timingSafeEqual(hashBuffer, derivedHash);
  } catch {
    return false;
  }
}

// ─── HMAC-signed stateless session token ─────────────────────────────────────

export interface TokenPayload {
  userId: number;
  role: "staff" | "board";
  username: string;
  displayName: string;
  iat: number;
}

export function createToken(user: {
  id: number;
  role: "staff" | "board";
  username: string;
  displayName: string;
}): string {
  const payload: TokenPayload = {
    userId: user.id,
    role: user.role,
    username: user.username,
    displayName: user.displayName,
    iat: Date.now(),
  };
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}

export function verifyToken(token: string): TokenPayload | null {
  const dot = token.lastIndexOf(".");
  if (dot === -1) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", SECRET).update(data).digest("base64url");
  try {
    if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const payload = JSON.parse(Buffer.from(data, "base64url").toString()) as TokenPayload;
    if (Date.now() > payload.iat + TOKEN_EXPIRY_MS) return null;
    return payload;
  } catch {
    return null;
  }
}
