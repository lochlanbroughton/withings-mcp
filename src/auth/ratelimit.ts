/**
 * Login throttling for /authorize and /admin:
 * - `AUTH_RATE_LIMITER` (Workers rate limiting binding) per IP and action: coarse request throttle.
 * - Failed-credential lockout in the vault DO: 5 failures / 10 min per IP, 20 / 10 min globally.
 */
import type { Env } from "../env.ts";
import type { VaultAuthApi } from "../vault/WithingsVault.ts";

export const LOCKOUT_WINDOW_MS = 10 * 60_000;
export const LOCKOUT_PER_IP = 5;
export const LOCKOUT_GLOBAL = 20;

export const clientIp = (request: Request) => request.headers.get("CF-Connecting-IP") ?? "unknown";

/** True when the request may proceed. Fails open if the binding is missing (local tests). */
export async function rateLimitOk(env: Env, request: Request, action: string): Promise<boolean> {
  if (!env.AUTH_RATE_LIMITER) return true;
  const { success } = await env.AUTH_RATE_LIMITER.limit({ key: `${action}:${clientIp(request)}` });
  return success;
}

const buckets = (ip: string) =>
  [
    { bucket: `ip:${ip}`, limit: LOCKOUT_PER_IP },
    { bucket: "global", limit: LOCKOUT_GLOBAL },
  ] as const;

/** ms until login attempts are allowed again (0 = allowed). */
export async function lockoutRemainingMs(vault: VaultAuthApi, ip: string): Promise<number> {
  const r = await Promise.all(buckets(ip).map((b) => vault.lockoutCheck(b.bucket, b.limit, LOCKOUT_WINDOW_MS)));
  return Math.max(...r);
}

export async function recordLoginFailure(vault: VaultAuthApi, ip: string): Promise<number> {
  const r = await Promise.all(buckets(ip).map((b) => vault.lockoutFail(b.bucket, b.limit, LOCKOUT_WINDOW_MS)));
  return Math.max(...r);
}

/** On success clear the IP's counter (the global one ages out on its own). */
export async function recordLoginSuccess(vault: VaultAuthApi, ip: string): Promise<void> {
  await vault.lockoutClear(`ip:${ip}`);
}
