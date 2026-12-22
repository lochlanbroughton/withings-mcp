import { AuthorizationError, type AuthRequest, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { handleAuthorize, verifyOwner } from "../../src/auth/authorize.ts";
import { hashPassword } from "../../src/auth/password.ts";
import { generateTotpSecret, totp } from "../../src/auth/totp.ts";
import type { Env } from "../../src/env.ts";
import { WithingsVault } from "../../src/vault/WithingsVault.ts";
import { bytesToB64, randomBytes } from "../../src/vault/crypto.ts";
import { fakeDurableObjectState } from "../helpers/do-sqlite.ts";

const ORIGIN = "https://withings.example.com";
const PASSWORD = "correct horse battery staple";
const TOTP_SECRET = generateTotpSecret();
let PASSWORD_HASH: string;
beforeAll(async () => {
  PASSWORD_HASH = await hashPassword(PASSWORD);
});

const authReq: AuthRequest = {
  responseType: "code",
  clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  scope: ["withings:read"],
  state: "st",
} as AuthRequest;

function fakeOAuth(over: Partial<OAuthHelpers> = {}) {
  let consumed = false;
  const helpers = {
    parseAuthRequest: vi.fn(async () => authReq),
    describeConsent: vi.fn(async () => ({
      clientId: authReq.clientId,
      clientName: `<script>alert("x")</script>Claude`,
      clientDomain: "claude.ai",
      redirectUri: authReq.redirectUri,
      redirectHost: "claude.ai",
      redirectIsLoopback: false,
      scope: ["withings:read"],
    })),
    beginConsent: vi.fn(async () => ({
      handle: "handle-1",
      headers: new Headers({ "Set-Cookie": "__Host-oauth-consent-abc=bind; Path=/; Secure; HttpOnly", "X-Frame-Options": "DENY" }),
    })),
    approveConsent: vi.fn(async (_req: Request, handle: string) => {
      if (handle !== "handle-1" || consumed) throw new AuthorizationError("invalid_request", { description: "Consent expired or already used" });
      consumed = true;
      return { request: authReq, headers: new Headers({ "Set-Cookie": "__Host-oauth-consent-abc=; Max-Age=0" }) };
    }),
    denyConsent: vi.fn(async () => ({
      request: authReq,
      redirectTo: `${authReq.redirectUri}?error=access_denied&state=st`,
      headers: new Headers({ "Set-Cookie": "__Host-oauth-consent-abc=; Max-Age=0" }),
    })),
    completeAuthorization: vi.fn(async () => ({ redirectTo: `${authReq.redirectUri}?code=abc&state=st` })),
    ...over,
  };
  return helpers;
}

function setup(over: Partial<OAuthHelpers> = {}, limiterOk = true) {
  const oauth = fakeOAuth(over);
  const env = {
    OAUTH_PROVIDER: oauth as unknown as OAuthHelpers,
    OWNER_PASSWORD_HASH: PASSWORD_HASH,
    OWNER_TOTP_SECRET: TOTP_SECRET,
    COOKIE_SIGNING_KEY: bytesToB64(randomBytes(32)),
    VAULT_ENC_KEY: bytesToB64(randomBytes(32)),
    AUTH_RATE_LIMITER: { limit: vi.fn(async () => ({ success: limiterOk })) },
  } as unknown as Env;
  const vault = new WithingsVault(fakeDurableObjectState(), env);
  return { env, vault, oauth };
}

const cookieHeader = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

function hidden(html: string, name: string) {
  const m = new RegExp(`name="${name}" value="([^"]*)"`).exec(html);
  return m ? m[1]!.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))) : "";
}

async function openPage(s: ReturnType<typeof setup>) {
  const res = await handleAuthorize(new Request(`${ORIGIN}/authorize?response_type=code`, { headers: { "CF-Connecting-IP": "1.2.3.4" } }), s.env, s.vault);
  const html = await res.text();
  return { res, html, cookies: cookieHeader(res), fields: { handle: hidden(html, "handle"), csrf: hidden(html, "csrf"), ctx: hidden(html, "ctx") } };
}

function post(page: Awaited<ReturnType<typeof openPage>>, body: Record<string, string>, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/authorize`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: page.cookies, Origin: ORIGIN, "CF-Connecting-IP": "1.2.3.4", ...headers },
    body: new URLSearchParams({ ...page.fields, ...body }),
  });
}

describe("/authorize GET", () => {
  it("renders the consent page with escaped client data and strict headers", async () => {
    const s = setup();
    const { res, html } = await openPage(s);
    expect(res.status).toBe(200);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&#60;script&#62;");
    expect(html).toContain("claude.ai");
    expect(html).toContain("withings:read");
    expect(html).toContain('name="password"');
    expect(html).toContain('name="totp"');
    const csp = res.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' https://claude.ai");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith("__Host-csrf=") && /HttpOnly/.test(c) && /Secure/.test(c) && /SameSite=Strict/.test(c))).toBe(true);
    expect(cookies.some((c) => c.startsWith("__Host-oauth-consent-abc="))).toBe(true);
  });

  it("redirects parse errors that carry a validated redirect, and renders the rest", async () => {
    const withRedirect = setup({
      parseAuthRequest: vi.fn(async () => {
        throw new AuthorizationError("invalid_scope", { description: "bad scope", redirectUri: authReq.redirectUri, state: "st" });
      }),
    });
    const r1 = await handleAuthorize(new Request(`${ORIGIN}/authorize`), withRedirect.env, withRedirect.vault);
    expect(r1.status).toBe(302);
    expect(r1.headers.get("Location")).toContain("error=invalid_scope");

    const noRedirect = setup({
      parseAuthRequest: vi.fn(async () => {
        throw new AuthorizationError("invalid_request", { description: "Unknown client <b>" });
      }),
    });
    const r2 = await handleAuthorize(new Request(`${ORIGIN}/authorize`), noRedirect.env, noRedirect.vault);
    expect(r2.status).toBe(400);
    expect(await r2.text()).toContain("Unknown client &#60;b&#62;");
  });

  it("is rate limited per IP", async () => {
    const s = setup({}, false);
    const r = await handleAuthorize(new Request(`${ORIGIN}/authorize`), s.env, s.vault);
    expect(r.status).toBe(429);
    expect(s.oauth.parseAuthRequest).not.toHaveBeenCalled();
  });
});

describe("/authorize POST", () => {
  it("approves with the right password and code", async () => {
    const s = setup();
    const page = await openPage(s);
    const res = await handleAuthorize(post(page, { decision: "approve", password: PASSWORD, totp: await totp(TOTP_SECRET) }), s.env, s.vault);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(`${authReq.redirectUri}?code=abc&state=st`);
    expect(s.oauth.approveConsent).toHaveBeenCalledWith(expect.any(Request), "handle-1", { scope: ["withings:read"] });
    expect(s.oauth.completeAuthorization).toHaveBeenCalledWith({
      request: authReq,
      userId: "owner",
      metadata: {},
      scope: ["withings:read"],
      props: { userId: "owner" },
    });
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-csrf=;"))).toBe(true);
  });

  it("re-renders on a wrong password without consuming the consent, then locks out after 5 failures", async () => {
    const s = setup();
    const page = await openPage(s);
    for (let i = 0; i < 4; i++) {
      const r = await handleAuthorize(post(page, { decision: "approve", password: "wrong", totp: "000000" }), s.env, s.vault);
      expect(r.status).toBe(401);
      expect(await r.text()).toContain("Wrong password or code.");
    }
    const fifth = await handleAuthorize(post(page, { decision: "approve", password: "wrong", totp: "000000" }), s.env, s.vault);
    expect(fifth.status).toBe(429);
    const locked = await handleAuthorize(post(page, { decision: "approve", password: PASSWORD, totp: await totp(TOTP_SECRET) }), s.env, s.vault);
    expect(locked.status).toBe(429);
    expect(locked.headers.get("Retry-After")).toBeTruthy();
    expect(s.oauth.approveConsent).not.toHaveBeenCalled();
    // A different IP is not locked.
    const other = await handleAuthorize(
      post(page, { decision: "approve", password: PASSWORD, totp: await totp(TOTP_SECRET) }, { "CF-Connecting-IP": "5.6.7.8" }),
      s.env,
      s.vault,
    );
    expect(other.status).toBe(302);
  });

  it("refuses a replayed TOTP code", async () => {
    const s = setup();
    const code = await totp(TOTP_SECRET);
    expect(await verifyOwner(s.env, s.vault, PASSWORD, code)).toEqual({ ok: true });
    expect(await verifyOwner(s.env, s.vault, PASSWORD, code)).toEqual({ ok: false, reason: "replayed" });
    const page = await openPage(s);
    const r = await handleAuthorize(post(page, { decision: "approve", password: PASSWORD, totp: code }), s.env, s.vault);
    expect(r.status).toBe(401);
    expect(await r.text()).toContain("already used");
  });

  it("rejects a missing or mismatched CSRF token and cross-origin posts", async () => {
    const s = setup();
    const page = await openPage(s);
    const good = { decision: "approve", password: PASSWORD, totp: await totp(TOTP_SECRET) };
    expect((await handleAuthorize(post(page, { ...good, csrf: "nope" }), s.env, s.vault)).status).toBe(403);
    expect((await handleAuthorize(post({ ...page, cookies: "" }, good), s.env, s.vault)).status).toBe(403);
    expect((await handleAuthorize(post(page, good, { Origin: "https://evil.example" }), s.env, s.vault)).status).toBe(403);
    expect(s.oauth.approveConsent).not.toHaveBeenCalled();
  });

  it("rejects a tampered or mismatched ctx field", async () => {
    const s = setup();
    const page = await openPage(s);
    const good = { decision: "approve", password: PASSWORD, totp: await totp(TOTP_SECRET) };
    expect((await handleAuthorize(post(page, { ...good, ctx: page.fields.ctx.replace(/.$/, "A") }), s.env, s.vault)).status).toBe(400);
    expect((await handleAuthorize(post(page, { ...good, handle: "handle-2" }), s.env, s.vault)).status).toBe(400);
  });

  it("deny redirects back to the client without credentials", async () => {
    const s = setup();
    const page = await openPage(s);
    const r = await handleAuthorize(post(page, { decision: "deny" }), s.env, s.vault);
    expect(r.status).toBe(302);
    expect(r.headers.get("Location")).toContain("error=access_denied");
    expect(s.oauth.denyConsent).toHaveBeenCalledWith(expect.any(Request), "handle-1");
  });

  it("shows an error page when the consent handle was already used", async () => {
    const s = setup();
    const page = await openPage(s);
    const ok = await handleAuthorize(post(page, { decision: "approve", password: PASSWORD, totp: await totp(TOTP_SECRET) }), s.env, s.vault);
    expect(ok.status).toBe(302);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31_000); // next TOTP step
    try {
      const again = await handleAuthorize(post(page, { decision: "approve", password: PASSWORD, totp: await totp(TOTP_SECRET) }), s.env, s.vault);
      expect(again.status).toBe(400);
      expect(await again.text()).toContain("already used");
    } finally {
      vi.useRealTimers();
    }
  });
});
