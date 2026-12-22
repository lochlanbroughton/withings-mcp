/**
 * The Withings connect flow.
 * - POST /admin/withings/connect (admin session + CSRF) asks the vault for a single-use `state`, binds it to
 *   this browser with a signed SameSite=Lax cookie (Withings redirects back cross-site, so a Strict cookie
 *   would not be sent), and redirects to Withings' authorize page.
 * - GET /withings/callback checks the cookie matches `state`, then the vault consumes the state and swaps
 *   the code (valid 30 s) for tokens. A bare GET/HEAD (no params) answers 200 so the Withings dashboard can
 *   check the URL.
 */
import type { Env } from "../env.ts";
import { clearCookie, hostCookie, parseCookies, seal, unseal } from "../auth/cookies.ts";
import { htmlResponse, page } from "../auth/consent.html.ts";
import { timingSafeEqualStr } from "../vault/crypto.ts";
import { vaultFor, CONNECT_STATE_TTL_MS, type VaultStub } from "../vault/WithingsVault.ts";
import { WithingsError } from "../withings/client.ts";
import { originOf } from "../lib/origin.ts";

export const CONNECT_COOKIE = "__Host-wconnect";
const PURPOSE = "withings-connect";

export const callbackUrl = (request: Request, env: Env) => `${originOf(request, env)}/withings/callback`;

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

/** Extracts an error code from an RPC error (codes are prefixed onto messages by the vault). */
export function errorCode(e: unknown): string {
  if (e instanceof WithingsError) return e.code;
  const m = e instanceof Error ? /^([A-Z_]{3,40}):/.exec(e.message) : null;
  return m?.[1] ?? "UNKNOWN";
}

/** Called from /admin (session and CSRF already checked). */
export async function startConnect(request: Request, env: Env, vault: VaultStub): Promise<Response> {
  let begin: { url: string; state: string };
  try {
    begin = await vault.beginConnect(callbackUrl(request, env));
  } catch (e) {
    return redirect(`/admin?msg=connect_failed&code=${encodeURIComponent(errorCode(e))}`);
  }
  const cookie = hostCookie(CONNECT_COOKIE, await seal(env.COOKIE_SIGNING_KEY, PURPOSE, begin.state), {
    maxAge: Math.floor(CONNECT_STATE_TTL_MS / 1000),
    sameSite: "Lax",
  });
  return redirect(begin.url, [cookie]);
}

export async function handleWithingsCallback(request: Request, env: Env, vault: VaultStub = vaultFor(env)): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const denied = url.searchParams.get("error");
  if (!code && !state && !denied)
    return htmlResponse(page("Withings callback", `<div class="card"><h1>Withings callback</h1><p class="muted">This is where Withings returns after you connect your account from /admin.</p></div>`));

  const done = (msg: string, errCode?: string) =>
    redirect(`/admin?msg=${msg}${errCode ? `&code=${encodeURIComponent(errCode)}` : ""}`, [clearCookie(CONNECT_COOKIE)]);
  if (denied) return done("connect_denied");

  const bound = await unseal(env.COOKIE_SIGNING_KEY, PURPOSE, parseCookies(request.headers.get("Cookie"))[CONNECT_COOKIE]);
  if (!bound || !state || !timingSafeEqualStr(bound, state)) return done("connect_failed", "STATE_MISMATCH");
  try {
    await vault.completeConnect(state, code ?? "", callbackUrl(request, env));
  } catch (e) {
    return done("connect_failed", errorCode(e));
  }
  return done("connected");
}
