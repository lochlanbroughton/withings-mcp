import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeUrl, mapStatus, TOKEN_INVALID, withingsPost, WithingsError } from "../../src/withings/client.ts";
import { decode, sourceOf } from "../../src/withings/meas.ts";
import { localDate, startOfDayEpoch, ttlForEnd, WithingsService } from "../../src/withings/service.ts";
import { summarize, toDays, toEntries } from "../../src/withings/normalize/body.ts";
import { FakeVault, fakeWithings } from "../helpers/fakes.ts";
import { group } from "../helpers/groups.ts";

const T0 = Date.UTC(2026, 11, 20, 12, 0, 0); // 07:00 on 2026-12-20 in New York (UTC-5)
const TZ = "America/New_York";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe("client", () => {
  it("maps Withings body statuses", () => {
    expect(mapStatus(0)).toBeNull();
    expect(mapStatus(401)).toBe(TOKEN_INVALID);
    expect(mapStatus(100)).toBe(TOKEN_INVALID);
    expect(mapStatus(601)).toBe("RATE_LIMITED");
    expect(mapStatus(503)).toBe("BAD_PARAMS");
    expect(mapStatus(522)).toBe("BACKEND_UNAVAILABLE");
    expect(mapStatus(2555)).toBe(TOKEN_INVALID);
  });

  it("posts form-encoded with a bearer token and returns the body", async () => {
    const f = fakeWithings({ "measure:getmeas": () => ({ measuregrps: [] }) });
    expect(await withingsPost(f, "measure", { action: "getmeas", meastypes: "1,6", offset: undefined }, "tok")).toEqual({ measuregrps: [] });
    expect(f.calls[0]!.auth).toBe("Bearer tok");
    expect(Object.fromEntries(f.calls[0]!.params)).toEqual({ action: "getmeas", meastypes: "1,6" });
  });

  it("turns statuses and HTTP errors into WithingsErrors", async () => {
    const f = (r: Response) => (async () => r) as unknown as typeof fetch;
    await expect(withingsPost(f(Response.json({ status: 601 })), "measure", { action: "getmeas" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(withingsPost(f(new Response("x", { status: 502 })), "measure", { action: "getmeas" })).rejects.toMatchObject({ code: "BACKEND_UNAVAILABLE" });
    await expect(withingsPost(f(new Response("not json")), "measure", { action: "getmeas" })).rejects.toMatchObject({ code: "SCHEMA_MISMATCH" });
    await expect(withingsPost(f(new Response("", { status: 429, headers: { "Retry-After": "30" } })), "m", { action: "a" })).rejects.toMatchObject({
      code: "RATE_LIMITED",
      details: { retryAfterSec: 30 },
    });
  });

  it("builds the authorize URL", () => {
    const u = new URL(authorizeUrl("cid", "https://x.example/withings/callback", "st"));
    expect(u.searchParams.get("scope")).toBe("user.info,user.metrics,user.activity");
  });
});

describe("measure decoding and dates", () => {
  it("decodes value × 10^unit without float noise", () => {
    expect(decode(72345, -3)).toBe(72.345);
    expect(decode(723, -1)).toBe(72.3);
    expect(decode(18, 0)).toBe(18);
    expect(sourceOf(0)).toBe("device");
    expect(sourceOf(2)).toBe("manual");
  });

  it("finds local midnight across a DST zone", () => {
    expect(new Date(startOfDayEpoch("2026-12-20", TZ) * 1000).toISOString()).toBe("2026-12-20T05:00:00.000Z");
    expect(new Date(startOfDayEpoch("2026-06-20", TZ) * 1000).toISOString()).toBe("2026-06-20T04:00:00.000Z");
    expect(localDate(Date.UTC(2026, 11, 20, 4, 30) / 1000, TZ)).toBe("2026-12-19");
  });

  it("never caches recent data for less than 10 minutes", () => {
    expect(ttlForEnd("2026-12-20", "2026-12-20")).toBe(600_000);
    expect(ttlForEnd("2026-12-19", "2026-12-20")).toBe(3_600_000);
    expect(ttlForEnd("2026-11-01", "2026-12-20")).toBe(7 * 86_400_000);
  });
});

describe("service", () => {
  it("pages getmeas, learns the timezone, caches, and sends local-day bounds", async () => {
    const vault = new FakeVault();
    const f = fakeWithings({
      "v2/user:getdevice": () => ({ devices: [{ type: "Scale", model: "Body+", battery: "high", timezone: TZ }] }),
      "measure:getmeas": (p) =>
        p.get("offset") === "1"
          ? { timezone: TZ, measuregrps: [group(2, "2026-12-20", 80.1)], more: 0 }
          : { timezone: TZ, measuregrps: [group(1, "2026-12-19", 80.5)], more: 1, offset: 1 },
    });
    const svc = new WithingsService(vault, { fetch: f });
    const groups = await svc.measures("2026-12-19", "2026-12-20", [1]);
    expect(groups.map((g) => g.grpid)).toEqual([1, 2]);
    const first = f.calls.find((c) => c.key === "measure:getmeas")!.params;
    expect(Number(first.get("startdate"))).toBe(startOfDayEpoch("2026-12-19", TZ));
    expect(Number(first.get("enddate"))).toBe(startOfDayEpoch("2026-12-21", TZ) - 1);
    const n = f.calls.length;
    await new WithingsService(vault, { fetch: f }).measures("2026-12-19", "2026-12-20", [1]);
    expect(f.calls.length).toBe(n); // timezone and both pages from cache
  });

  it("refreshes once on a refused access token, then gives up with REAUTH_REQUIRED", async () => {
    const vault = new FakeVault();
    vault.cache.set("meta:timezone", { value: TZ, storedAt: 0, expiresAt: Infinity });
    let refusals = 1;
    const f = fakeWithings({ "v2/user:getgoals": () => (refusals-- > 0 ? Response.json({ status: 401 }) : { goals: { steps: 10000 } }) });
    expect((await new WithingsService(vault, { fetch: f }).goals()).steps).toBe(10000);
    expect(vault.bearerCalls).toEqual([false, true]);
    expect(f.calls[1]!.auth).toBe("Bearer test-token-refreshed");

    refusals = 5;
    await expect(new WithingsService(vault, { fetch: f }).goals({ fresh: true })).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
    expect(vault.outcomes.at(-1)).toEqual({ ok: false, code: "REAUTH_REQUIRED" });
  });

  it("fails fast when not connected or rate limited, and reports a 601", async () => {
    const vault = new FakeVault();
    const f = fakeWithings({ "v2/user:getdevice": () => Response.json({ status: 601 }) });
    vault.statusOverride = { state: "not_connected" };
    await expect(new WithingsService(vault, { fetch: f }).devices()).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    vault.statusOverride = { rateLimitedUntil: Date.now() + 60_000 };
    await expect(new WithingsService(vault, { fetch: f }).devices()).rejects.toMatchObject({ code: "RATE_LIMITED", details: { retryAfterSec: 60 } });
    vault.statusOverride = {};
    await expect(new WithingsService(vault, { fetch: f }).devices()).rejects.toBeInstanceOf(WithingsError);
    expect(vault.outcomes.at(-1)).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect(f.calls.length).toBe(1);
  });
});

describe("body composition normalisation", () => {
  it("keeps the last reading per day, merges split groups and smooths the trend across gaps", () => {
    const groups = [
      group(1, "2026-12-01", 82),
      group(2, "2026-12-02", 81, { fat: 20 }),
      group(3, "2026-12-02", 80.6), // later the same day, weight only
      group(4, "2026-12-05", 80, { fat: 19.5, muscle: 60.2, water: 45.1, bone: 3.2 }),
    ];
    const entries = toEntries(groups, TZ);
    expect(entries[0]!.timestamp).toBe("2026-12-01T07:00:00-05:00");
    const days = toDays(entries);
    expect(days.map((d) => d.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-05"]);
    expect(days[1]).toMatchObject({ weigh_ins: 2, weight_kg: 80.6, fat_ratio_pct: 20 });
    expect(days[0]!.trend_weight_kg).toBe(82);
    expect(days[1]!.trend_weight_kg).toBe(Number((80.6 + (82 - 80.6) * 0.9).toFixed(2)));
    // Three days elapsed: the previous trend decays by 0.9^3.
    const t1 = 80.6 + (82 - 80.6) * 0.9;
    expect(days[2]!.trend_weight_kg).toBe(Number((80 + (t1 - 80) * 0.729).toFixed(2)));
    const s = summarize(entries, days, "2026-12-05")!;
    expect(s).toMatchObject({ entries: 4, change_kg: -2, first: { weight_kg: 82 }, min: { weight_kg: 80 }, max: { weight_kg: 82 } });
    expect(s.latest).toMatchObject({ date: "2026-12-05", weight_kg: 80, muscle_mass_kg: 60.2, hydration_kg: 45.1, bone_mass_kg: 3.2 });
    expect(s.trend_change_30d_kg).toBeNull(); // range shorter than 30 days
  });

  it("computes a weekly rate from the 28-day trend", () => {
    const groups = Array.from({ length: 28 }, (_, i) => group(i + 1, new Date(Date.UTC(2026, 10, 23 + i)).toISOString().slice(0, 10), 85 - i * 0.1));
    const entries = toEntries(groups, TZ);
    const days = toDays(entries);
    const s = summarize(entries, days, "2026-12-20")!;
    expect(s.weekly_rate_kg).toBeLessThan(0);
    expect(s.weekly_rate_kg).toBeGreaterThan(-0.7);
    expect(s.trend_change_7d_kg).toBeLessThan(0);
  });

  it("returns null for no weigh-ins", () => {
    expect(summarize([], [], "2026-12-20")).toBeNull();
  });
});
