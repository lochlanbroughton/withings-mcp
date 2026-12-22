// Synthetic, deterministic data in the contract shapes, for the local harness and tests. Not real Withings data.
import type { BodyCompInput, BodyCompResult, BodyDay } from "../../src/apps/contract.ts";

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };
}
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

export const FIXTURE_TODAY = "2026-12-20";

function shift(date: string, days: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

const SPAN: Record<string, number> = { last_7_days: 7, last_30_days: 30, last_90_days: 90, last_365_days: 365, all: 730 };

export function body(input: BodyCompInput = {}): BodyCompResult {
  const span = SPAN[input.range ?? "last_90_days"] ?? 90;
  const end = input.end_date ?? FIXTURE_TODAY;
  const start = input.start_date ?? shift(end, -(span - 1));
  const r = rng(42);
  const days: BodyDay[] = [];
  let trend: number | null = null;
  let gap = 1;
  // A slow cut from ~86 kg, weighing most mornings, with water noise.
  for (let i = 0, d = shift(end, -729); d <= end; i++, d = shift(d, 1)) {
    if (r() < 0.25) {
      gap++;
      continue;
    }
    const base = 86 - i * 0.008 + Math.sin(i / 40) * 0.6;
    const w = round(base + (r() - 0.5) * 1.6, 2);
    trend = trend === null ? w : w + (trend - w) * 0.9 ** gap;
    gap = 1;
    const fat = round(24 - i * 0.004 + (r() - 0.5) * 1.2, 1);
    if (d < start) continue;
    days.push({
      date: d,
      weigh_ins: 1,
      weight_kg: w,
      fat_ratio_pct: fat,
      fat_mass_kg: round((w * fat) / 100, 2),
      fat_free_mass_kg: round(w - (w * fat) / 100, 2),
      muscle_mass_kg: round(w * (1 - fat / 100) * 0.95, 2),
      hydration_kg: round(w * 0.55 + (r() - 0.5), 2),
      bone_mass_kg: 3.3,
      trend_weight_kg: round(trend, 2),
    });
  }
  const last = days[days.length - 1];
  const first = days[0];
  const ws = days.map((d) => d.weight_kg!);
  const trendAt = (date: string) => [...days].reverse().find((d) => d.date <= date)?.trend_weight_kg ?? null;
  const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : round(a - b, 2));
  return {
    start_date: start,
    end_date: end,
    time_zone: "Australia/Sydney",
    days,
    summary: last
      ? {
          entries: days.length,
          latest: {
            date: last.date,
            timestamp: `${last.date}T07:12:00+11:00`,
            weight_kg: last.weight_kg,
            trend_weight_kg: last.trend_weight_kg,
            fat_ratio_pct: last.fat_ratio_pct,
            fat_mass_kg: last.fat_mass_kg,
            muscle_mass_kg: last.muscle_mass_kg,
            hydration_kg: last.hydration_kg,
            bone_mass_kg: last.bone_mass_kg,
          },
          first: { date: first!.date, weight_kg: first!.weight_kg },
          min: { date: days[ws.indexOf(Math.min(...ws))]!.date, weight_kg: Math.min(...ws) },
          max: { date: days[ws.indexOf(Math.max(...ws))]!.date, weight_kg: Math.max(...ws) },
          change_kg: diff(last.weight_kg, first!.weight_kg),
          trend_change_7d_kg: span >= 7 ? diff(last.trend_weight_kg, trendAt(shift(end, -7))) : null,
          trend_change_30d_kg: span > 30 ? diff(last.trend_weight_kg, trendAt(shift(end, -30))) : null,
          weekly_rate_kg: -0.06,
          fat_mass_change_kg: diff(last.fat_mass_kg, first!.fat_mass_kg),
          muscle_mass_change_kg: diff(last.muscle_mass_kg, first!.muscle_mass_kg),
        }
      : null,
    goal: { weight_kg: 78, to_go_kg: last?.trend_weight_kg != null ? round(last.trend_weight_kg - 78, 2) : null },
  };
}

const ok = (structuredContent: unknown) => ({ content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent });

/** Tool handlers the harness answers app calls with. */
export const tools: Record<string, (args: Record<string, unknown>) => unknown> = {
  withings_body_composition_get: (args) => ok(body(args as BodyCompInput)),
};
