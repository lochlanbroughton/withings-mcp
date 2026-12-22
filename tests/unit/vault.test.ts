import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyOutcome,
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  WithingsVault,
  initialHealth,
  lockoutRemaining,
  MAX_CACHE_VALUE_CHARS,
  REFRESH_ROTATE_AFTER_MS,
} from "../../src/vault/WithingsVault.ts";
import { bytesToB64, randomBytes } from "../../src/vault/crypto.ts";
import type { Env } from "../../src/env.ts";
import { fakeDurableObjectState } from "../helpers/do-sqlite.ts";
import { fakeWithings, type Route } from "../helpers/fakes.ts";

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const CLIENT_ID = "client-id-abcdef123456";
const CLIENT_SECRET = "client-secret-xyz789";
const REDIRECT = "https://withings.example.com/withings/callback";

class TestVault extends WithingsVault {
  refreshes = 0;
  issued = 0;
  /** Withings v2/oauth2 requesttoken handler; default issues a new pair each time. */
  token: Route = (p) => {
    if (p.get("grant_type") === "refresh_token") this.refreshes++;
    this.issued++;
    return { userid: "4242", access_token: `access-${this.issued}`, refresh_token: `refresh-${this.issued}`, expires_in: 10800, scope: "user.info,user.metrics,user.activity", token_type: "Bearer" };
  };
  fake = fakeWithings({ "v2/oauth2:requesttoken": (p, h) => this.token(p, h) });
  protected override fetcher() {
    return this.fake;
  }
}

function makeEnv(over: Partial<Env> = {}): Env {
  return { VAULT_ENC_KEY: bytesToB64(randomBytes(32)), ...over } as Env;
}

function makeVault(env = makeEnv(), ctx = fakeDurableObjectState()) {
  return { vault: new TestVault(ctx, env), ctx, env };
}

async function connected() {
  const v = makeVault();
  await v.vault.setClient(CLIENT_ID, CLIENT_SECRET);
  const { state } = await v.vault.beginConnect(REDIRECT);
  await v.vault.completeConnect(state, "auth-code", REDIRECT);
  return v;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe("WithingsVault: client and connect", () => {
  it("is unconfigured, then not_connected, then healthy; secrets and tokens are stored encrypted", async () => {
    const { vault, ctx } = makeVault();
    expect((await vault.status()).state).toBe("unconfigured");
    await expect(vault.bearer(false)).rejects.toThrow(/^NOT_CONNECTED:/);
    await vault.setClient(CLIENT_ID, CLIENT_SECRET);
    expect(await vault.status()).toMatchObject({ state: "not_connected", clientConfigured: true, clientIdHint: "client…" });
    await expect(vault.bearer(false)).rejects.toThrow(/^NOT_CONNECTED:/);

    const { url, state } = await vault.beginConnect(REDIRECT);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://account.withings.com/oauth2_user/authorize2");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: "code",
      client_id: CLIENT_ID,
      scope: "user.info,user.metrics,user.activity",
      redirect_uri: REDIRECT,
      state,
    });
    await vault.completeConnect(state, "auth-code", REDIRECT);
    const sent = vault.fake.calls[0]!.params;
    expect(Object.fromEntries(sent)).toMatchObject({ grant_type: "authorization_code", code: "auth-code", client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: REDIRECT });
    expect(await vault.status()).toMatchObject({ state: "healthy", userId: "4242", connectedAt: T0, accessExpiresAt: T0 + 10_800_000 });
    expect((await vault.bearer(false)).accessToken).toBe("access-1");

    const dump = JSON.stringify([...ctx.db.prepare("SELECT * FROM client").all(), ...ctx.db.prepare("SELECT * FROM tokens").all()]);
    for (const secret of [CLIENT_SECRET, "access-1", "refresh-1"]) expect(dump).not.toContain(secret);
  });

  it("rejects a wrong, reused or expired state", async () => {
    const { vault } = makeVault();
    await vault.setClient(CLIENT_ID, CLIENT_SECRET);
    const { state } = await vault.beginConnect(REDIRECT);
    await expect(vault.completeConnect("nope", "code", REDIRECT)).rejects.toThrow(/^BAD_PARAMS:/);
    await expect(vault.completeConnect(state, "code", REDIRECT)).rejects.toThrow(/^BAD_PARAMS:/); // consumed by the failed try
    const again = await vault.beginConnect(REDIRECT);
    vi.setSystemTime(T0 + 11 * MIN);
    await expect(vault.completeConnect(again.state, "code", REDIRECT)).rejects.toThrow(/^BAD_PARAMS:/);
    expect(vault.issued).toBe(0);
  });

  it("surfaces a refused code exchange and stores nothing", async () => {
    const { vault } = makeVault();
    await vault.setClient(CLIENT_ID, CLIENT_SECRET);
    vault.token = () => Response.json({ status: 503, error: "Invalid Params: invalid code" });
    const { state } = await vault.beginConnect(REDIRECT);
    await expect(vault.completeConnect(state, "stale", REDIRECT)).rejects.toThrow(/^BAD_PARAMS:/);
    expect((await vault.status()).state).toBe("not_connected");
  });

  it("saving a new client drops tokens and cache; disconnect keeps the client; wipe removes all", async () => {
    const { vault } = await connected();
    await vault.cachePut("k", 1, MIN);
    await vault.disconnect();
    expect(await vault.status()).toMatchObject({ state: "not_connected", clientConfigured: true, cacheEntries: 0 });
    const { state } = await vault.beginConnect(REDIRECT);
    await vault.completeConnect(state, "c", REDIRECT);
    await vault.setClient("other-client", "other-secret");
    expect((await vault.status()).state).toBe("not_connected");
    await vault.wipe();
    expect((await vault.status()).state).toBe("unconfigured");
  });

  it("refuses malformed client credentials", async () => {
    const { vault } = makeVault();
    await expect(vault.setClient("", "x")).rejects.toThrow();
    await expect(vault.setClient("a b", "x")).rejects.toThrow();
    await expect(vault.setClient("a", "x".repeat(600))).rejects.toThrow();
  });
});

describe("WithingsVault: bearer and refresh", () => {
  it("reuses the access token until 10 min before expiry, then refreshes and saves the rotated refresh token", async () => {
    const { vault, ctx, env } = await connected();
    expect((await vault.bearer(false)).accessToken).toBe("access-1");
    vi.setSystemTime(T0 + 10_800_000 - 11 * MIN);
    expect((await vault.bearer(false)).accessToken).toBe("access-1");
    vi.setSystemTime(T0 + 10_800_000 - 9 * MIN);
    expect((await vault.bearer(false)).accessToken).toBe("access-2");
    expect(vault.fake.calls[1]!.params.get("refresh_token")).toBe("refresh-1");
    // A fresh instance over the same storage must use the rotated refresh token.
    const again = new TestVault(ctx, env);
    again.issued = 2;
    await again.bearer(true);
    expect(again.fake.calls[0]!.params.get("refresh_token")).toBe("refresh-2");
  });

  it("single-flights concurrent refreshes", async () => {
    const { vault } = await connected();
    const [a, b, c] = await Promise.all([vault.bearer(true), vault.bearer(true), vault.bearer(true)]);
    expect(vault.refreshes).toBe(1);
    expect(a.accessToken).toBe("access-2");
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it("marks reauth_required when Withings refuses the refresh token, and testConnection retries it", async () => {
    const { vault } = await connected();
    vault.token = () => Response.json({ status: 503, error: "Invalid Params: invalid refresh_token" });
    await expect(vault.bearer(true)).rejects.toThrow(/^REAUTH_REQUIRED:/);
    expect((await vault.status()).state).toBe("reauth_required");
    await expect(vault.bearer(false)).rejects.toThrow(/^REAUTH_REQUIRED:/);
    vault.token = (p) => ({ userid: "4242", access_token: "access-9", refresh_token: "refresh-9", expires_in: 10800, scope: p.get("x") ?? "" });
    await vault.testConnection();
    expect((await vault.status()).state).toBe("healthy");
    expect((await vault.bearer(false)).accessToken).toBe("access-9");
  });

  it("keeps the tokens on a transient refresh failure and records a rate limit", async () => {
    const { vault } = await connected();
    vault.token = () => new Response("down", { status: 502 });
    await expect(vault.bearer(true)).rejects.toThrow(/^BACKEND_UNAVAILABLE:/);
    expect((await vault.status()).state).toBe("healthy");
    vault.token = () => Response.json({ status: 601, error: "Too many request" });
    await expect(vault.bearer(true)).rejects.toThrow(/^RATE_LIMITED:/);
    const s = await vault.status();
    expect(s.rateLimitedUntil).toBe(T0 + BACKOFF_START_MS);
    await expect(vault.bearer(false)).rejects.toThrow(/^RATE_LIMITED:/);
  });

  it("maintenance rotates a refresh token older than 30 days, and leaves a young one alone", async () => {
    const { vault } = await connected();
    await vault.maintenance();
    expect(vault.refreshes).toBe(0);
    vi.setSystemTime(T0 + REFRESH_ROTATE_AFTER_MS + DAY);
    await vault.maintenance();
    expect(vault.refreshes).toBe(1);
    expect((await vault.status()).refreshIssuedAt).toBe(T0 + REFRESH_ROTATE_AFTER_MS + DAY);
  });
});

describe("WithingsVault: health via report()", () => {
  it("degrades after 3 backend failures in 10 minutes and recovers on success", async () => {
    const { vault } = await connected();
    for (let i = 0; i < 3; i++) await vault.report({ ok: false, code: "BACKEND_UNAVAILABLE" });
    expect((await vault.status()).state).toBe("degraded");
    await vault.report({ ok: true });
    expect((await vault.status()).state).toBe("healthy");
  });

  it("honours retryAfterSec, otherwise backs off 15 min doubling to 6 h, reset on success", () => {
    let h = applyOutcome(initialHealth(), { ok: false, code: "RATE_LIMITED", retryAfterSec: 30 }, T0);
    expect(h.rate_limited_until).toBe(T0 + 30_000);
    h = applyOutcome(initialHealth(), { ok: false, code: "RATE_LIMITED" }, T0);
    expect(h.backoff_ms).toBe(BACKOFF_START_MS);
    for (let i = 0; i < 10; i++) h = applyOutcome(h, { ok: false, code: "RATE_LIMITED" }, T0);
    expect(h.backoff_ms).toBe(BACKOFF_MAX_MS);
    h = applyOutcome(h, { ok: true }, T0 + BACKOFF_MAX_MS + 1);
    expect(h.backoff_ms).toBe(0);
  });

  it("REAUTH_REQUIRED sets reauth_required; NOT_FOUND changes nothing", () => {
    const h = applyOutcome(initialHealth(), { ok: false, code: "REAUTH_REQUIRED" }, T0);
    expect(h.state).toBe("reauth_required");
    expect(applyOutcome(h, { ok: false, code: "NOT_FOUND" }, T0)).toBe(h);
  });
});

describe("WithingsVault: cache", () => {
  it("stores JSON with a TTL, counts entries, clears", async () => {
    const { vault } = makeVault();
    await vault.cachePut("a", { x: 1 }, MIN);
    expect(await vault.cacheGet("a")).toEqual({ value: { x: 1 }, storedAt: T0 });
    vi.setSystemTime(T0 + 2 * MIN);
    expect(await vault.cacheGet("a")).toBeNull();
    await vault.cachePut("b", 1, MIN);
    expect(await vault.cacheClear()).toBe(2);
  });

  it("skips oversized values and non-positive TTLs", async () => {
    const { vault } = makeVault();
    await vault.cachePut("big", "x".repeat(MAX_CACHE_VALUE_CHARS + 1), MIN);
    await vault.cachePut("zero", 1, 0);
    expect((await vault.status()).cacheEntries).toBe(0);
  });
});

describe("WithingsVault: auth helpers", () => {
  it("locks a bucket after the limit and unlocks when failures age out", async () => {
    const { vault } = makeVault();
    for (let i = 0; i < 4; i++) expect(await vault.lockoutFail("ip", 5, 10 * MIN)).toBe(0);
    expect(await vault.lockoutFail("ip", 5, 10 * MIN)).toBe(10 * MIN);
    vi.setSystemTime(T0 + 10 * MIN);
    expect(await vault.lockoutCheck("ip", 5, 10 * MIN)).toBe(0);
  });

  it("lockoutRemaining uses the oldest failure that keeps the count at the limit", () => {
    expect(lockoutRemaining([0, 1000, 2000], 2, 10_000, 3000)).toBe(8000);
  });

  it("accepts each TOTP step once and never an older one", async () => {
    const { vault } = makeVault();
    expect(await vault.consumeTotpStep(100)).toBe(true);
    expect(await vault.consumeTotpStep(100)).toBe(false);
    expect(await vault.consumeTotpStep(99)).toBe(false);
    expect(await vault.consumeTotpStep(101)).toBe(true);
  });
});
