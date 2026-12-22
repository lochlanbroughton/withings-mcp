/**
 * HMAC-signed cookies (COOKIE_SIGNING_KEY): the `__Host-csrf` double-submit token and the
 * `__Host-admin` session. Every signature is domain-separated by a purpose string.
 */
import { b64ToBytes, bytesToB64url, randomBytes, timingSafeEqualStr } from "../vault/crypto.ts";

export const CSRF_COOKIE = "__Host-csrf";
export const ADMIN_COOKIE = "__Host-admin";
export const ADMIN_SESSION_SEC = 15 * 60;
const CSRF_TTL_SEC = 30 * 60;

const keyCache = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string | undefined): Promise<CryptoKey> {
  if (!secret) throw new Error("COOKIE_SIGNING_KEY is not set");
  let p = keyCache.get(secret);
  if (!p) {
    let raw: Uint8Array<ArrayBuffer>;
    try {
      raw = b64ToBytes(secret.trim());
      if (raw.length < 32) throw new Error("short");
    } catch {
      raw = new TextEncoder().encode(secret);
    }
    if (raw.length < 32) throw new Error("COOKIE_SIGNING_KEY must be at least 32 bytes");
    p = crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keyCache.set(secret, p);
  }
  return p;
}

export async function sign(secret: string | undefined, purpose: string, payload: string): Promise<string> {
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(`${purpose}\n${payload}`));
  return bytesToB64url(new Uint8Array(mac));
}

/** `payload.signature`, where payload must not contain '.'. */
export async function seal(secret: string | undefined, purpose: string, payload: string): Promise<string> {
  return `${payload}.${await sign(secret, purpose, payload)}`;
}

/** Returns the payload if the signature is valid, else null. */
export async function unseal(secret: string | undefined, purpose: string, sealed: string | null | undefined): Promise<string | null> {
  if (!sealed) return null;
  const i = sealed.lastIndexOf(".");
  if (i <= 0) return null;
  const payload = sealed.slice(0, i);
  const expected = await sign(secret, purpose, payload);
  return timingSafeEqualStr(expected, sealed.slice(i + 1)) ? payload : null;
}

/** base64url(JSON) so it never contains '.'. */
export const encodeJson = (v: unknown) => bytesToB64url(new TextEncoder().encode(JSON.stringify(v)));
export function decodeJson<T>(s: string): T | null {
  try {
    return JSON.parse(new TextDecoder().decode(b64ToBytes(s))) as T;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

export interface CookieOptions {
  maxAge: number;
  sameSite?: "Strict" | "Lax";
  httpOnly?: boolean;
}

/** `__Host-` cookies: Secure, Path=/, no Domain. */
export function hostCookie(name: string, value: string, o: CookieOptions): string {
  return `${name}=${value}; Max-Age=${o.maxAge}; Path=/; Secure; ${o.httpOnly === false ? "" : "HttpOnly; "}SameSite=${o.sameSite ?? "Strict"}`;
}

export const clearCookie = (name: string) => hostCookie(name, "", { maxAge: 0 });

// ----- CSRF (double submit, signed) -----

/** Issues a CSRF token: put `token` in a hidden field and send `cookie` as Set-Cookie. */
export async function issueCsrf(secret: string | undefined, purpose: string): Promise<{ token: string; cookie: string }> {
  const token = bytesToB64url(randomBytes(24));
  const exp = Math.floor(Date.now() / 1000) + CSRF_TTL_SEC;
  const value = await seal(secret, `csrf:${purpose}`, `${token}~${exp}`);
  return { token, cookie: hostCookie(CSRF_COOKIE, value, { maxAge: CSRF_TTL_SEC, sameSite: "Strict" }) };
}

/** True when the signed cookie is valid, unexpired, and its token equals the submitted field. */
export async function verifyCsrf(secret: string | undefined, purpose: string, request: Request, field: unknown): Promise<boolean> {
  const cookie = parseCookies(request.headers.get("Cookie"))[CSRF_COOKIE];
  const payload = await unseal(secret, `csrf:${purpose}`, cookie);
  if (!payload || typeof field !== "string") return false;
  const [token, exp] = payload.split("~");
  if (!token || !(Number(exp) > Date.now() / 1000)) return false;
  return timingSafeEqualStr(token, field);
}

/** Rejects cross-site POSTs by Origin when the browser sends one (defence in depth next to CSRF tokens). */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin || origin === "null") return origin !== "null";
  return origin === new URL(request.url).origin;
}

// ----- admin session -----

export async function issueAdminSession(secret: string | undefined): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const value = await seal(secret, "admin", encodeJson({ v: 1, iat: now, exp: now + ADMIN_SESSION_SEC, sid: bytesToB64url(randomBytes(12)) }));
  return hostCookie(ADMIN_COOKIE, value, { maxAge: ADMIN_SESSION_SEC, sameSite: "Strict" });
}

export async function readAdminSession(secret: string | undefined, request: Request): Promise<{ exp: number } | null> {
  const payload = await unseal(secret, "admin", parseCookies(request.headers.get("Cookie"))[ADMIN_COOKIE]);
  if (!payload) return null;
  const s = decodeJson<{ v: number; exp: number }>(payload);
  if (!s || s.v !== 1 || !(s.exp > Date.now() / 1000)) return null;
  return { exp: s.exp };
}
