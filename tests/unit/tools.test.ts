import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeVault, fakeWithings, testDeps } from "../helpers/fakes.ts";
import { callTool, rpc } from "../helpers/mcp.ts";
import { addDays } from "../../src/lib/dates.ts";
import { group } from "../helpers/groups.ts";

const T0 = Date.UTC(2026, 11, 20, 17, 0, 0); // 12:00 in New York on 2026-12-20
const TZ = "America/New_York";
const TODAY = "2026-12-20";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

function withings(opts: { groups?: ReturnType<typeof group>[]; activity?: unknown[]; goalKg?: number | null } = {}) {
  const groups = opts.groups ?? Array.from({ length: 40 }, (_, i) => group(i + 1, addDays(TODAY, -39 + i), 82 - i * 0.05, { fat: 22 - i * 0.02, muscle: 60, water: 44, bone: 3.1 }));
  return fakeWithings({
    "v2/user:getdevice": () => ({ devices: [{ type: "Scale", model: "Body+", battery: "low", timezone: TZ, last_session_date: Math.floor(T0 / 1000) - 3600, fw: "1234" }] }),
    "v2/user:getgoals": () => ({ goals: { steps: 10000, sleep: 28800, ...(opts.goalKg === null ? {} : { weight: { value: (opts.goalKg ?? 78) * 1000, unit: -3 } }) } }),
    "measure:getmeas": (p) => {
      const s = Number(p.get("startdate"));
      const e = Number(p.get("enddate"));
      return { timezone: TZ, measuregrps: groups.filter((g) => g.date >= s && g.date <= e), more: 0 };
    },
    "v2/measure:getactivity": () => ({ activities: opts.activity ?? [], more: false }),
  });
}

describe("tools", () => {
  it("lists exactly the 7 read-only tools, with the app on body composition", async () => {
    const { tools } = await rpc(testDeps(withings()), "tools/list");
    expect(tools.map((t: any) => t.name).sort()).toEqual([
      "withings_activity_daily_get",
      "withings_body_composition_get",
      "withings_connection_status",
      "withings_devices_get",
      "withings_goals_get",
      "withings_measurements_get",
      "withings_overview",
    ]);
    for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tools.find((t: any) => t.name === "withings_body_composition_get")._meta.ui.resourceUri).toBe("ui://withings/body");
  });

  it("withings_connection_status explains how to fix an unconnected server", async () => {
    const vault = new FakeVault();
    vault.statusOverride = { state: "not_connected", connectedAt: null };
    const r = await callTool(testDeps(withings(), vault), "withings_connection_status");
    expect(r.structuredContent).toMatchObject({ state: "not_connected", healthy: false });
    expect(r.structuredContent.next_step).toMatch(/Connect Withings/);
  });

  it("withings_body_composition_get returns days, trend, summary and goal for the range", async () => {
    const r = await callTool(testDeps(withings()), "withings_body_composition_get", { range: "last_30_days" });
    expect(r.isError).toBeFalsy();
    const s = r.structuredContent;
    expect(s.start_date).toBe(addDays(TODAY, -29));
    expect(s.end_date).toBe(TODAY);
    expect(s.time_zone).toBe(TZ);
    expect(s.days).toHaveLength(30);
    expect(s.days[0].trend_weight_kg).not.toBe(s.days[0].weight_kg); // warmed up from before the range
    expect(s.summary.latest.date).toBe(TODAY);
    expect(s.summary.latest.muscle_mass_kg).toBe(60);
    expect(s.summary.weekly_rate_kg).toBeLessThan(0);
    expect(s.goal.weight_kg).toBe(78);
    expect(s.goal.to_go_kg).toBeGreaterThan(0);
    expect(s.entries).toBeUndefined();
    const d = await callTool(testDeps(withings()), "withings_body_composition_get", { range: "last_7_days", response_format: "detailed" });
    expect(d.structuredContent.entries).toHaveLength(7);
  });

  it("withings_body_composition_get notes an empty range", async () => {
    const r = await callTool(testDeps(withings({ groups: [], goalKg: null })), "withings_body_composition_get", {});
    expect(r.structuredContent).toMatchObject({ days: [], summary: null, goal: null });
    expect(r.structuredContent.notes[0]).toMatch(/No weigh-ins/);
  });

  it("withings_measurements_get decodes chosen types", async () => {
    const r = await callTool(testDeps(withings()), "withings_measurements_get", { types: ["weight_kg", "fat_ratio_pct"], range: "last_7_days" });
    const s = r.structuredContent;
    expect(s.count).toBe(7);
    expect(Object.keys(s.groups[0].values).sort()).toEqual(["fat_ratio_pct", "weight_kg"]);
    expect(s.groups[0].source).toBe("device");
  });

  it("withings_activity_daily_get handles a scale-only account", async () => {
    const r = await callTool(testDeps(withings()), "withings_activity_daily_get", {});
    expect(r.structuredContent.days).toEqual([]);
    expect(r.structuredContent.notes[0]).toMatch(/scale alone/);
    const r2 = await callTool(testDeps(withings({ activity: [{ date: TODAY, steps: 4321, distance: 3000, soft: 1200, is_tracker: false }] })), "withings_activity_daily_get", {});
    expect(r2.structuredContent.days[0]).toMatchObject({ steps: 4321, soft_min: 20, source: "app" });
    expect(r2.structuredContent.totals).toMatchObject({ days_with_data: 1, avg_steps: 4321 });
  });

  it("withings_activity_daily_get treats 0 steps and 0 distance as no step data", async () => {
    const activity = [
      { date: addDays(TODAY, -1), steps: 0, distance: 0, elevation: 3, hr_average: 70, is_tracker: false },
      { date: TODAY, steps: 5000, distance: 3500, is_tracker: false },
    ];
    const r = await callTool(testDeps(withings({ activity })), "withings_activity_daily_get", {});
    const s = r.structuredContent;
    expect(s.days[0]).toMatchObject({ steps: null, distance_m: null, floors: 3, hr_avg_bpm: 70 });
    expect(s.totals).toMatchObject({ days_with_data: 1, avg_steps: 5000 });
    expect(s.notes.join(" ")).toMatch(/No step data on 1 of 2 days/);
    const o = await callTool(testDeps(withings({ activity: [activity[0]] })), "withings_overview");
    expect(o.structuredContent.steps).toBeNull();
  });

  it("withings_overview combines body, goal, devices and flags", async () => {
    const r = await callTool(testDeps(withings()), "withings_overview");
    const s = r.structuredContent;
    expect(s.date).toBe(TODAY);
    expect(s.days_since_last_weigh_in).toBe(0);
    expect(s.body.latest.weight_kg).toBeCloseTo(80.05, 2);
    expect(s.steps).toBeNull();
    expect(s.flags).toContain("Body+ battery is low.");
    expect(s.latest_weigh_in.date).toBe(TODAY);
  });

  it("withings_overview still shows the latest weigh-in when it is older than 30 days", async () => {
    const groups = [group(1, addDays(TODAY, -100), 75, { fat: 20 }), group(2, addDays(TODAY, -90), 74.5, { fat: 19.5 })];
    const s = (await callTool(testDeps(withings({ groups })), "withings_overview")).structuredContent;
    expect(s.body).toBeNull();
    expect(s.latest_weigh_in).toMatchObject({ date: addDays(TODAY, -90), weight_kg: 74.5, fat_ratio_pct: 19.5 });
    expect(s.days_since_last_weigh_in).toBe(90);
    expect(s.goal.weight_kg).toBe(78);
    expect(s.goal.to_go_kg).not.toBeNull();
    expect(s.flags).toContain("No weigh-in for 90 days.");
  });

  it("withings_devices_get and withings_goals_get", async () => {
    const d = await callTool(testDeps(withings()), "withings_devices_get");
    expect(d.structuredContent.devices[0]).toMatchObject({ model: "Body+", battery: "low", firmware: "1234" });
    const g = await callTool(testDeps(withings()), "withings_goals_get");
    expect(g.structuredContent).toEqual({ steps: 10000, sleep_h: 8, weight_kg: 78 });
  });

  it("maps errors to a payload with a fix", async () => {
    const vault = new FakeVault();
    vault.statusOverride = { state: "reauth_required" };
    const r = await callTool(testDeps(withings(), vault), "withings_overview");
    expect(r.isError).toBe(true);
    const err = JSON.parse(r.content[0].text).error;
    expect(err.code).toBe("REAUTH_REQUIRED");
    expect(err.fix).toMatch(/\/admin/);
  });
});
