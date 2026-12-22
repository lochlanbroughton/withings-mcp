/**
 * /admin: password + TOTP login, a 15-minute signed `__Host-admin` session (HttpOnly, Secure,
 * SameSite=Strict), vault status, and CSRF-protected POSTs to save the Withings app credentials, connect,
 * test, disconnect, wipe and clear the cache.
 */
import type { Env } from "../env.ts";
import { verifyOwner } from "../auth/authorize.ts";
import { ADMIN_COOKIE, clearCookie, issueAdminSession, issueCsrf, readAdminSession, sameOrigin, verifyCsrf } from "../auth/cookies.ts";
import { errorPage, htmlResponse } from "../auth/consent.html.ts";
import { AUTHORIZE_URL } from "../withings/client.ts";
import { clientIp, lockoutRemainingMs, rateLimitOk, recordLoginFailure, recordLoginSuccess } from "../auth/ratelimit.ts";
import { vaultFor, type VaultStub } from "../vault/WithingsVault.ts";
import { callbackUrl, errorCode, startConnect } from "./connect.ts";
import { dashboardPage, loginPage } from "./ui.html.ts";

const CSRF_PURPOSE = "admin";

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

export async function handleAdmin(request: Request, env: Env, vault: VaultStub = vaultFor(env)): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/admin";
  const session = await readAdminSession(env.COOKIE_SIGNING_KEY, request);

  if (request.method === "GET" || request.method === "HEAD") {
    if (path !== "/admin") return redirect("/admin");
    const csrf = await issueCsrf(env.COOKIE_SIGNING_KEY, CSRF_PURPOSE);
    const headers = new Headers({ "Set-Cookie": csrf.cookie });
    const msg = url.searchParams.get("msg");
    if (!session) {
      if (!(await rateLimitOk(env, request, "admin-get"))) return errorPage("Too many requests", "Wait a minute and try again.", 429);
      return htmlResponse(loginPage({ csrf: csrf.token, msg }), { headers });
    }
    const status = await vault.status();
    return htmlResponse(
      dashboardPage(status, { csrf: csrf.token, msg, code: url.searchParams.get("code"), sessionExp: session.exp, callbackUrl: callbackUrl(request, env) }),
      // The Connect form POSTs here and is redirected to Withings; CSP form-action also governs that redirect.
      { headers, formOrigins: [new URL(AUTHORIZE_URL).origin] },
    );
  }

  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });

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
  if (!sameOrigin(request) || !(await verifyCsrf(env.COOKIE_SIGNING_KEY, CSRF_PURPOSE, request, field("csrf"))))
    return redirect("/admin?msg=csrf");

  if (path === "/admin/login") return login(request, env, vault, form);
  if (path === "/admin/logout") return redirect("/admin?msg=logged_out", [clearCookie(ADMIN_COOKIE)]);
  if (!session) return redirect("/admin");

  switch (path) {
    case "/admin/client": {
      const clientId = field("clientId").trim();
      const clientSecret = field("clientSecret").trim();
      const ok = (v: string) => v.length > 0 && v.length <= 512 && !/\s/.test(v);
      if (!ok(clientId) || !ok(clientSecret)) return redirect("/admin?msg=bad_client");
      await vault.setClient(clientId, clientSecret);
      return redirect("/admin?msg=client_saved");
    }
    case "/admin/withings/connect":
      return startConnect(request, env, vault);
    case "/admin/withings/test":
      try {
        await vault.testConnection();
        return redirect("/admin?msg=test_ok");
      } catch (e) {
        return redirect(`/admin?msg=test_failed&code=${encodeURIComponent(errorCode(e))}`);
      }
    case "/admin/withings/disconnect":
      await vault.disconnect();
      return redirect("/admin?msg=disconnected");
    case "/admin/wipe":
      if (field("confirm") !== "yes") return redirect("/admin?msg=confirm_wipe");
      await vault.wipe();
      return redirect("/admin?msg=wiped");
    case "/admin/cache/clear":
      await vault.cacheClear();
      return redirect("/admin?msg=cache_cleared");
    default:
      return new Response("Not found", { status: 404 });
  }
}

async function login(request: Request, env: Env, vault: VaultStub, form: FormData): Promise<Response> {
  // The CSRF cookie was just verified and stays valid: re-render with the same token.
  const csrf = String(form.get("csrf") ?? "");
  const fail = (error: string, status: number) => htmlResponse(loginPage({ csrf, error }), { status });
  if (!(await rateLimitOk(env, request, "admin-post"))) return fail("Too many requests. Wait a minute and try again.", 429);
  const ip = clientIp(request);
  const locked = await lockoutRemainingMs(vault, ip);
  if (locked > 0) return fail(`Too many failed attempts. Try again in ${Math.ceil(locked / 60_000)} minute(s).`, 429);
  const check = await verifyOwner(env, vault, form.get("password"), form.get("totp"));
  if (!check.ok) {
    if (check.reason === "replayed") return fail("That code was already used. Wait for the next code.", 401);
    await recordLoginFailure(vault, ip);
    return fail("Wrong password or code.", 401);
  }
  await recordLoginSuccess(vault, ip);
  return redirect("/admin", [await issueAdminSession(env.COOKIE_SIGNING_KEY)]);
}
