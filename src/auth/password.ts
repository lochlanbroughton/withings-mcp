/**
 * Owner password hashing: PBKDF2-HMAC-SHA256.
 * Format: `pbkdf2-sha256$<iterations>$<salt b64>$<hash b64>`.
 * Workers' WebCrypto caps PBKDF2 at 100 000 iterations, so that is what we use.
 */
import { b64ToBytes, bytesToB64, randomBytes, timingSafeEqual } from "../vault/crypto.ts";

export const PBKDF2_ITERATIONS = 100_000;
const MAX_ITERATIONS = 100_000;
const HASH_BYTES = 32;

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number, bytes: number): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, bytes * 8);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string, iterations = PBKDF2_ITERATIONS, salt: Uint8Array<ArrayBuffer> = randomBytes(16)): Promise<string> {
  if (!password) throw new Error("Password must not be empty");
  if (iterations < 1 || iterations > MAX_ITERATIONS) throw new Error(`iterations must be 1..${MAX_ITERATIONS}`);
  const hash = await derive(password, salt, iterations, HASH_BYTES);
  return `pbkdf2-sha256$${iterations}$${bytesToB64(salt)}$${bytesToB64(hash)}`;
}

/** Verifies a password against a stored hash in constant time. Malformed hashes verify as false. */
export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  const parts = (stored ?? "").trim().split("$");
  // Always do the PBKDF2 work so a malformed/missing hash doesn't answer faster.
  let iterations = PBKDF2_ITERATIONS;
  let salt: Uint8Array<ArrayBuffer> = new Uint8Array(16);
  let expected: Uint8Array = new Uint8Array(HASH_BYTES);
  let valid = false;
  if (parts.length === 4 && parts[0] === "pbkdf2-sha256") {
    const it = Number(parts[1]);
    try {
      if (Number.isInteger(it) && it >= 1 && it <= MAX_ITERATIONS) {
        salt = b64ToBytes(parts[2]!);
        expected = b64ToBytes(parts[3]!);
        iterations = it;
        valid = salt.length >= 8 && expected.length >= 16;
      }
    } catch {
      valid = false;
    }
  }
  const got = await derive(password ?? "", salt, iterations, expected.length || HASH_BYTES);
  return timingSafeEqual(got, expected) && valid;
}
