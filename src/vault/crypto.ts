/**
 * AES-256-GCM encryption for secrets at rest in the WithingsVault Durable Object, plus small
 * byte/base64 helpers shared by the auth code.
 *
 * - Key: `VAULT_ENC_KEY`, 32 random bytes, base64 (scripts/setup-secrets.ts generates it).
 * - Each value gets a fresh random 12-byte IV. The IV and `KEY_VERSION` are stored next to the ciphertext.
 * - `aad` binds a ciphertext to its purpose ("client_secret", "access_token", "refresh_token") so rows can't be swapped.
 *
 * Rotation: bump `KEY_VERSION` and pass the old key under its version to `decryptString` via the keyring;
 * `WithingsVault` re-encrypts on the next write.
 */

export const KEY_VERSION = 1;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
}

export function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, ""));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function bytesToB64url(bytes: Uint8Array): string {
  return bytesToB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Constant-time comparison of two byte arrays (length difference returns false without early exit on content). */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  return timingSafeEqual(enc.encode(a), enc.encode(b));
}

/** Imports a base64 32-byte key as an AES-256-GCM CryptoKey. Throws if missing or the wrong size. */
export async function importVaultKey(b64: string | undefined): Promise<CryptoKey> {
  if (!b64) throw new Error("VAULT_ENC_KEY is not set");
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = b64ToBytes(b64.trim());
  } catch {
    throw new Error("VAULT_ENC_KEY is not valid base64");
  }
  if (raw.length !== 32) throw new Error("VAULT_ENC_KEY must decode to exactly 32 bytes");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export interface Sealed {
  /** base64 ciphertext including the 16-byte GCM tag. */
  ciphertext: string;
  /** base64 12-byte IV. */
  iv: string;
  keyVersion: number;
}

export async function encryptString(key: CryptoKey, plaintext: string, aad: string, keyVersion = KEY_VERSION): Promise<Sealed> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(`${aad}|v${keyVersion}`) },
    key,
    enc.encode(plaintext),
  );
  return { ciphertext: bytesToB64(new Uint8Array(ct)), iv: bytesToB64(iv), keyVersion };
}

/**
 * Decrypts a value sealed by `encryptString`. `keys` maps key versions to CryptoKeys (a single key is
 * treated as the current version). Throws on tampering, wrong AAD, or an unknown key version.
 */
export async function decryptString(keys: CryptoKey | Map<number, CryptoKey>, sealed: Sealed, aad: string): Promise<string> {
  const key = keys instanceof Map ? keys.get(sealed.keyVersion) : sealed.keyVersion === KEY_VERSION ? keys : undefined;
  if (!key) throw new Error(`No vault key for key_version ${sealed.keyVersion}`);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(sealed.iv), additionalData: enc.encode(`${aad}|v${sealed.keyVersion}`) },
    key,
    b64ToBytes(sealed.ciphertext),
  );
  return dec.decode(pt);
}
