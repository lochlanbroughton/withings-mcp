/**
 * RFC 6238 TOTP (HMAC-SHA-1, 6 digits, 30 s step), accepting ±1 step of clock drift.
 * `verifyTotp` returns the matched time step so callers can refuse replays (WithingsVault.consumeTotpStep).
 */
import { randomBytes, timingSafeEqualStr } from "../vault/crypto.ts";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_STEP_SEC = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32 (RFC 4648), ignoring case, spaces, hyphens and `=` padding. Throws on other characters. */
export function base32Decode(input: string): Uint8Array<ArrayBuffer> {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export async function hotp(key: Uint8Array<ArrayBuffer>, counter: number, digits = TOTP_DIGITS, hash: "SHA-1" | "SHA-256" | "SHA-512" = "SHA-1"): Promise<string> {
  const msg = new Uint8Array(8);
  const view = new DataView(msg.buffer);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg));
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin =
    ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const totpStep = (nowMs: number) => Math.floor(nowMs / 1000 / TOTP_STEP_SEC);

/** The code for `nowMs` (used by tests and the setup script's self-check). */
export function totp(secretB32: string, nowMs = Date.now()): Promise<string> {
  return hotp(base32Decode(secretB32), totpStep(nowMs));
}

/**
 * Checks `code` against steps now-1, now, now+1. Returns the matching step, or null.
 * Every candidate is computed and compared in constant time regardless of where the match is.
 */
export async function verifyTotp(secretB32: string | undefined, code: string, nowMs = Date.now(), window = 1): Promise<number | null> {
  const normalized = (code ?? "").replace(/\s+/g, "");
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = base32Decode(secretB32 ?? "");
  } catch {
    return null;
  }
  if (key.length < 10) return null;
  const shapeOk = /^\d{6}$/.test(normalized);
  const step = totpStep(nowMs);
  let match: number | null = null;
  for (let d = -window; d <= window; d++) {
    const expected = await hotp(key, step + d);
    if (timingSafeEqualStr(expected, shapeOk ? normalized : "xxxxxx") && match === null) match = step + d;
  }
  return shapeOk ? match : null;
}

/** 20 random bytes (160 bits, the RFC 4226 recommendation) as base32. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function otpauthUri(secretB32: string, account = "owner", issuer = "Withings MCP"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret: secretB32, issuer, algorithm: "SHA1", digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SEC) });
  return `otpauth://totp/${label}?${q.toString().replace(/\+/g, "%20")}`;
}
