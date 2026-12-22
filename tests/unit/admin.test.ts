import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handleAdmin } from "../../src/admin/routes.ts";
import { CONNECT_COOKIE, errorCode, handleWithingsCallback } from "../../src/admin/connect.ts";
import { hashPassword } from "../../src/auth/password.ts";
import { escapeHtml } from "../../src/auth/consent.html.ts";
import { generateTotpSecret, totp } from "../../src/auth/totp.ts";
import type { Env } from "../../src/env.ts";
import { WithingsVault } from "../../src/vault/WithingsVault.ts";
import { fakeWithings } from "../helpers/fakes.ts";
import { bytesToB64, randomBytes } from "../../src/vault/crypto.ts";
import { fakeDurableObjectState } from "../helpers/do-sqlite.ts";

const ORIGIN = "https://withings.example.com";
const PASSWORD = "admin password 123";
const TOTP_SECRET = generateTotpSecret();
const CLIENT_ID = "client-id-abcdef123";
const CLIENT_SECRET = "client-secret-never-shown";
let PASSWORD_HASH: string;
beforeAll(async () => {
  PASSWORD_HASH = await hashPassword(PASSWORD);
});
afterEach(() => vi.useRealTimers());

class TestVault extends WithingsVault {
  refuse = false;
  fake = fakeWithings({
    "v2/oauth2:requesttoken": () =>
      this.refuse
        ? Response.json({ status: 503, error: "Invalid Params" })
        : { userid: "1", access_token: "access-token-value", refresh_token: "refresh-token-value", expires_in: 10800, scope: "user.info,user.metrics,user.activity" },
  });
  protected override fetcher() {
    return this.fake;
  }
}

function setup() {
  const env = {
    OWNER_PASSWORD_HASH: PASSWORD_HASH,
    OWNER_TOTP_SECRET: TOTP_SECRET,
    COOKIE_SIGNING_KEY: bytesToB64(randomBytes(32)),
    VAULT_ENC_KEY: bytesToB64(randomBytes(32)),
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
  } as unknown as Env;
  const vault = new TestVault(fakeDurableObjectState(), env);
  const jar = new Map<string, string>();
  const absorb = (res: Response) => {
    for (const c of res.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const [k, v] = kv!.split("=");
      if (attrs.some((a) => a.trim() === "Max-Age=0")) jar.delete(k!);
      else jar.set(k!, v ?? "");
    }
    return res;
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  let csrf = "";
  const get = async (path = "/admin") => {
    const res = absorb(await handleAdmin(new Request(ORIGIN + path, { headers: { Cookie: cookie() } }), env, vault));
    const html = await res.text();
    csrf = /name="csrf" value="([^"]*)"/.exec(html)?.[1] ?? csrf;
    return { res, html };
  };
  const post = async (path: string, body: Record<string, string> = {}, headers: Record<string, string> = {}) =>
    absorb(
      await handleAdmin(
        new Request(ORIGIN + path, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie(), Origin: ORIGIN, "CF-Connecting-IP": "9.9.9.9", ...headers },
          body: new URLSearchParams({ csrf, ...body }),
        }),
        env,
        vault,
      ),
    );
  const login = async () => {
    await get();
    const r = await post("/admin/login", { password: PASSWORD, totp: await totp(TOTP_SECRET) });
    expect(r.status).toBe(303);
    return r;
  };
  const callback = async (query: string) =>
    absorb(await handleWithingsCallback(new Request(`${ORIGIN}/withings/callback${query}`, { headers: { Cookie: cookie() } }), env, vault));
  const connect = async () => {
    await s0.login();
    await get();
    await post("/admin/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    await get();
    const r = await post("/admin/withings/connect");
    const state = new URL(r.headers.get("Location")!).searchParams.get("state")!;
    const back = await callback(`?code=the-code&state=${encodeURIComponent(state)}`);
    expect(back.headers.get("Location")).toBe("/admin?msg=connected");
    await get();
  };
  const s0 = { env, vault, jar, get, post, login, callback, connect };
  return s0;
}

describe("/admin", () => {
  it("shows the login form until signed in; session cookie is __Host-, HttpOnly, Secure, Strict, 15 min", async () => {
    const s = setup();
    const { res, html } = await s.get();
    expect(html).toContain('action="/admin/login"');
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
    const r = await s.login();
    const c = r.headers.getSetCookie().find((x) => x.startsWith("__Host-admin="))!;
    expect(c).toMatch(/Max-Age=900/);
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Secure/);
    expect(c).toMatch(/SameSite=Strict/);
    const dash = await s.get();
    expect(dash.html).toContain("No Withings app saved");
    expect(dash.html).toContain(escapeHtml(`${ORIGIN}/withings/callback`));
  });

  it("rejects wrong credentials and locks out after 5 failures", async () => {
    const s = setup();
    await s.get();
    for (let i = 0; i < 5; i++) expect((await s.post("/admin/login", { password: "nope", totp: "123456" })).status).toBe(401);
    const r = await s.post("/admin/login", { password: PASSWORD, totp: await totp(TOTP_SECRET) });
    expect(r.status).toBe(429);
    expect(s.jar.has("__Host-admin")).toBe(false);
  });

  it("requires a session for actions", async () => {
    const s = setup();
    await s.get();
    const r = await s.post("/admin/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    expect(r.headers.get("Location")).toBe("/admin");
    expect((await s.vault.status()).state).toBe("unconfigured");
    expect((await s.post("/admin/withings/connect")).headers.get("Location")).toBe("/admin");
  });

  it("saves the app and never echoes the secret; validates input", async () => {
    const s = setup();
    await s.login();
    await s.get();
    expect((await s.post("/admin/client", { clientId: "has space", clientSecret: "x" })).headers.get("Location")).toBe("/admin?msg=bad_client");
    expect((await s.post("/admin/client", { clientId: CLIENT_ID, clientSecret: "" })).headers.get("Location")).toBe("/admin?msg=bad_client");
    expect((await s.post("/admin/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET })).headers.get("Location")).toBe("/admin?msg=client_saved");
    const { html } = await s.get("/admin?msg=client_saved");
    expect(html).not.toContain(CLIENT_SECRET);
    expect(html).not.toContain(CLIENT_ID);
    expect(html).toContain("client…");
    expect(html).toContain("Connect Withings");
  });

  it("connects: redirect to Withings with a browser-bound state, callback stores tokens", async () => {
    const s = setup();
    await s.login();
    await s.get();
    await s.post("/admin/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const { res: dash } = await s.get();
    // Browsers apply CSP form-action to the redirect after the Connect POST, so Withings must be allowed.
    expect(dash.headers.get("Content-Security-Policy")).toContain("form-action 'self' https://account.withings.com;");
    const r = await s.post("/admin/withings/connect");
    const loc = new URL(r.headers.get("Location")!);
    expect(loc.origin).toBe("https://account.withings.com");
    expect(loc.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/withings/callback`);
    const c = r.headers.getSetCookie().find((x) => x.startsWith(`${CONNECT_COOKIE}=`))!;
    expect(c).toMatch(/SameSite=Lax/);
    expect(c).toMatch(/HttpOnly/);
    const state = loc.searchParams.get("state")!;
    const back = await s.callback(`?code=the-code&state=${encodeURIComponent(state)}`);
    expect(back.headers.get("Location")).toBe("/admin?msg=connected");
    expect(s.jar.has(CONNECT_COOKIE)).toBe(false);
    expect((await s.vault.status()).state).toBe("healthy");
    const { html } = await s.get("/admin?msg=connected");
    expect(html).not.toContain("access-token-value");
    expect(html).not.toContain("refresh-token-value");
    expect(html).toContain("Withings connected.");
  });

  it("refuses a callback without the matching browser cookie, and handles a denial", async () => {
    const s = setup();
    await s.login();
    await s.get();
    await s.post("/admin/client", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    await s.get();
    const r = await s.post("/admin/withings/connect");
    const state = new URL(r.headers.get("Location")!).searchParams.get("state")!;
    s.jar.delete(CONNECT_COOKIE);
    expect((await s.callback(`?code=x&state=${state}`)).headers.get("Location")).toBe("/admin?msg=connect_failed&code=STATE_MISMATCH");
    expect((await s.callback("?error=access_denied&state=x")).headers.get("Location")).toBe("/admin?msg=connect_denied");
    expect((await s.vault.status()).state).toBe("not_connected");
  });

  it("answers a bare GET on the callback URL (dashboard URL check)", async () => {
    const s = setup();
    const r = await s.callback("");
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Withings callback");
  });

  it("tests the connection and reports only an error code", async () => {
    const s = setup();
    await s.connect();
    expect((await s.post("/admin/withings/test")).headers.get("Location")).toBe("/admin?msg=test_ok");
    s.vault.refuse = true;
    expect((await s.post("/admin/withings/test")).headers.get("Location")).toBe("/admin?msg=test_failed&code=REAUTH_REQUIRED");
    const evil = await s.get("/admin?msg=test_failed&code=%3Cscript%3E");
    expect(evil.html).not.toContain("<script>");
  });

  it("clears the cache, disconnects and wipes (with confirmation)", async () => {
    const s = setup();
    await s.connect();
    await s.vault.cachePut("k", 1, 60_000);
    expect((await s.post("/admin/cache/clear")).headers.get("Location")).toBe("/admin?msg=cache_cleared");
    expect(await s.vault.cacheGet("k")).toBeNull();
    expect((await s.post("/admin/withings/disconnect")).headers.get("Location")).toBe("/admin?msg=disconnected");
    expect((await s.vault.status()).state).toBe("not_connected");
    expect((await s.post("/admin/wipe")).headers.get("Location")).toBe("/admin?msg=confirm_wipe");
    expect((await s.post("/admin/wipe", { confirm: "yes" })).headers.get("Location")).toBe("/admin?msg=wiped");
    expect((await s.vault.status()).state).toBe("unconfigured");
  });

  it("rejects POSTs without a valid CSRF token or from another origin", async () => {
    const s = setup();
    await s.login();
    await s.get();
    expect((await s.post("/admin/cache/clear", { csrf: "forged" })).headers.get("Location")).toBe("/admin?msg=csrf");
    expect((await s.post("/admin/cache/clear", {}, { Origin: "https://evil.example" })).headers.get("Location")).toBe("/admin?msg=csrf");
  });

  it("logs out and expires sessions after 15 minutes", async () => {
    const s = setup();
    await s.login();
    expect((await s.get()).html).toContain("Save app");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await s.get()).html).toContain('action="/admin/login"');
    vi.useRealTimers();
    const s2 = setup();
    await s2.login();
    await s2.get();
    await s2.post("/admin/logout");
    expect(s2.jar.has("__Host-admin")).toBe(false);
  });

  it("errorCode reads vault error prefixes", () => {
    expect(errorCode(new Error("REAUTH_REQUIRED: gone"))).toBe("REAUTH_REQUIRED");
    expect(errorCode(new Error("boom"))).toBe("UNKNOWN");
  });
});
