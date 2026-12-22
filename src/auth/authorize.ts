/**
 * GET/POST /authorize: the owner signs in (password + TOTP) and approves the client on one page.
 *
 * - The OAuth request is kept server-side by the provider's consent transaction (`beginConsent`):
 *   the form carries only a single-use, browser-bound `handle`.
 * - A signed `__Host-csrf` double-submit cookie protects the POST; a signed `ctx` field carries
 *   what the page shows so it can be re-rendered after a wrong password without consuming the handle.
 * - Throttled per IP (AUTH_RATE_LIMITER) with a failed-attempt lockout in the vault (5 per 10 min).
 */
import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import type { Env } from "../env.ts";
import { vaultFor, type VaultAuthApi } from "../vault/WithingsVault.ts";
import { clearCookie, CSRF_COOKIE, decodeJson, encodeJson, issueCsrf, sameOrigin, seal, unseal, verifyCsrf } from "./cookies.ts";
import { consentPage, errorPage, htmlResponse, mergeHeaders, type ConsentView } from "./consent.html.ts";
import { verifyPassword } from "./password.ts";
import { clientIp, lockoutRemainingMs, rateLimitOk, recordLoginFailure, recordLoginSuccess } from "./ratelimit.ts";
import { verifyTotp } from "./totp.ts";

export const OWNER_USER_ID = "owner";
export const GRANTED_SCOPE = ["withings:read"];
const CTX_TTL_SEC = 10 * 60;

export type OwnerCheck = { ok: true } | { ok: false; reason: "bad_credentials" | "replayed" };

/**
 * Verifies password + TOTP (both always evaluated), then consumes the TOTP step so a code works once.
 * Does not touch lockout counters; callers do.
 */
export async function verifyOwner(env: Env, vault: VaultAuthApi, password: unknown, code: unknown, now = Date.now()): Promise<OwnerCheck> {
  const [pwOk, step] = await Promise.all([
    verifyPassword(typeof password === "string" ? password : "", env.OWNER_PASSWORD_HASH),
    verifyTotp(env.OWNER_TOTP_SECRET, typeof code === "string" ? code : "", now),
  ]);
  if (!pwOk || step === null) return { ok: false, reason: "bad_credentials" };
  if (!(await vault.consumeTotpStep(step))) return { ok: false, reason: "replayed" };
  return { ok: true };
}

const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));

function redirectOrigin(uri: string): string[] {
  try {
    const o = new URL(uri).origin;
    return o && o !== "null" ? [o] : [];
  } catch {
    return [];
  }
}

function tooMany(): Response {
  const r = errorPage("Too many requests", "Too many sign-in requests from your network. Wait a minute and try again.", 429);
  r.headers.set("Retry-After", "60");
  return r;
}

interface SignedCtx extends ConsentView {
  handle: string;
  exp: number;
}

export async function handleAuthorize(request: Request, env: Env, vault: VaultAuthApi = vaultFor(env)): Promise<Response> {
  try {
    if (request.method === "GET" || request.method === "HEAD") return await showConsent(request, env);
    if (request.method === "POST") return await submitConsent(request, env, vault);
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return new Response(null, { status: 302, headers: { Location: error.redirectTo, "Cache-Control": "no-store" } });
    }
    if (error instanceof AuthorizationError) return errorPage("Authorization failed", error.description || "This sign-in link is invalid or has expired. Start again from your app.");
    if (error instanceof CimdFetchError) return errorPage("Unknown app", "This app could not be verified: its client metadata document could not be fetched.");
    throw error;
  }
}

async function showConsent(request: Request, env: Env): Promise<Response> {
  if (!(await rateLimitOk(env, request, "authorize-get"))) return tooMany();
  const oauth = env.OAUTH_PROVIDER;
  const authReq = await oauth.parseAuthRequest(request);
  const d = await oauth.describeConsent(authReq); // before beginConsent: a failed lookup leaves nothing in KV
  const consent = await oauth.beginConsent(authReq);
  const view: ConsentView = {
    clientName: d.clientName,
    clientId: d.clientId,
    ...(d.clientDomain ? { clientDomain: d.clientDomain } : {}),
    redirectUri: d.redirectUri,
    redirectHost: d.redirectHost,
    redirectIsLoopback: d.redirectIsLoopback,
    scope: d.scope,
  };
  const ctx = await seal(env.COOKIE_SIGNING_KEY, "consent-view", encodeJson({ ...view, handle: consent.handle, exp: Math.floor(Date.now() / 1000) + CTX_TTL_SEC } satisfies SignedCtx));
  const csrf = await issueCsrf(env.COOKIE_SIGNING_KEY, "authorize");
  const headers = new Headers();
  mergeHeaders(headers, consent.headers);
  headers.append("Set-Cookie", csrf.cookie);
  return htmlResponse(consentPage(view, { handle: consent.handle, csrf: csrf.token, ctx }), {
    headers,
    formOrigins: redirectOrigin(d.redirectUri),
  });
}

async function submitConsent(request: Request, env: Env, vault: VaultAuthApi): Promise<Response> {
  if (!(await rateLimitOk(env, request, "authorize-post"))) return tooMany();
  const ip = clientIp(request);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorPage("Bad request", "The form could not be read.");
  }
  const field = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : "";
  };
  if (!sameOrigin(request) || !(await verifyCsrf(env.COOKIE_SIGNING_KEY, "authorize", request, field("csrf"))))
    return errorPage("Session expired", "This page expired or was opened in another browser. Start again from your app.", 403);

  const handle = field("handle");
  const payload = await unseal(env.COOKIE_SIGNING_KEY, "consent-view", field("ctx"));
  const ctx = payload ? decodeJson<SignedCtx>(payload) : null;
  if (!ctx || ctx.handle !== handle || !(ctx.exp > Date.now() / 1000))
    return errorPage("Session expired", "This page expired. Start again from your app.", 400);
  const { handle: _h, exp: _e, ...view } = ctx;
  const oauth = env.OAUTH_PROVIDER;
  const formOrigins = redirectOrigin(view.redirectUri);

  if (field("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    const headers = mergeHeaders(new Headers({ "Cache-Control": "no-store" }), denied.headers);
    headers.set("Location", denied.redirectTo);
    headers.append("Set-Cookie", clearCookie(CSRF_COOKIE));
    return new Response(null, { status: 302, headers });
  }

  const rerender = (error: string, status: number) =>
    htmlResponse(consentPage(view, { handle, csrf: field("csrf"), ctx: field("ctx"), error }), { status, formOrigins });

  const locked = await lockoutRemainingMs(vault, ip);
  if (locked > 0) {
    const r = rerender(`Too many failed attempts. Try again in ${minutes(locked)} minute(s).`, 429);
    r.headers.set("Retry-After", String(Math.ceil(locked / 1000)));
    return r;
  }

  const check = await verifyOwner(env, vault, form.get("password"), form.get("totp"));
  if (!check.ok) {
    if (check.reason === "replayed") return rerender("That code was already used. Wait for the next code and try again.", 401);
    const nowLocked = await recordLoginFailure(vault, ip);
    return rerender(
      nowLocked > 0 ? `Wrong password or code. Too many failed attempts; try again in ${minutes(nowLocked)} minute(s).` : "Wrong password or code.",
      nowLocked > 0 ? 429 : 401,
    );
  }
  await recordLoginSuccess(vault, ip);

  const approved = await oauth.approveConsent(request, handle, { scope: GRANTED_SCOPE });
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request, // from the provider's storage, not from the form
    userId: OWNER_USER_ID,
    metadata: {},
    scope: GRANTED_SCOPE,
    props: { userId: OWNER_USER_ID },
  });
  const headers = mergeHeaders(new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }), approved.headers);
  headers.set("Location", redirectTo);
  headers.append("Set-Cookie", clearCookie(CSRF_COOKIE));
  return new Response(null, { status: 302, headers });
}
