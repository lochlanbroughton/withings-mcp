import type { BodyDay, BodySummary } from "../../apps/contract.ts";
import { addDays, daysBetween, toIsoWithOffset, type Ymd } from "../../lib/dates.ts";
import { BY_TYPE, decode, sourceOf } from "../meas.ts";
import type { MeasureGroup } from "../schemas.ts";
import { localDate } from "../service.ts";

export const BODY_KEYS = ["weight_kg", "fat_ratio_pct", "fat_mass_kg", "fat_free_mass_kg", "muscle_mass_kg", "hydration_kg", "bone_mass_kg"] as const;
type BodyKey = (typeof BODY_KEYS)[number];
type Values = Record<BodyKey, number | null>;

const empty = (): Values => Object.fromEntries(BODY_KEYS.map((k) => [k, null])) as Values;

export interface Entry extends Values {
  epoch: number;
  timestamp: string | null;
  date: Ymd;
  source: string;
}

/** Measure groups → one entry per weigh-in with decoded body composition values. */
export function toEntries(groups: MeasureGroup[], timeZone: string): Entry[] {
  const out: Entry[] = [];
  for (const g of groups) {
    const v = empty();
    let any = false;
    for (const m of g.measures) {
      const t = BY_TYPE.get(m.type);
      if (!t || !(BODY_KEYS as readonly string[]).includes(t.key)) continue;
      v[t.key as BodyKey] = decode(m.value, m.unit);
      any = true;
    }
    if (!any) continue;
    out.push({ ...v, epoch: g.date, timestamp: toIsoWithOffset(g.date * 1000, timeZone), date: localDate(g.date, timeZone), source: sourceOf(g.attrib) });
  }
  return out.sort((a, b) => a.epoch - b.epoch);
}

/** Smoothing factor per calendar day (Hacker's Diet style exponential moving average). */
export const TREND_ALPHA = 0.1;

/** Last weigh-in per day, with an exponentially smoothed trend weight carried across gaps. */
export function toDays(entries: Entry[]): BodyDay[] {
  const byDate = new Map<Ymd, { last: Entry; count: number; partial: Values }>();
  for (const e of entries) {
    const d = byDate.get(e.date);
    // A body-comp reading may arrive as a separate group a moment after the weight: keep the latest non-null of each.
    const partial = d ? { ...d.partial } : empty();
    for (const k of BODY_KEYS) if (e[k] !== null) partial[k] = e[k];
    byDate.set(e.date, { last: e, count: (d?.count ?? 0) + 1, partial });
  }
  const dates = [...byDate.keys()].sort();
  const days: BodyDay[] = [];
  let trend: number | null = null;
  let prev: Ymd | null = null;
  for (const date of dates) {
    const { count, partial } = byDate.get(date)!;
    const w = partial.weight_kg;
    if (w !== null) {
      if (trend === null) trend = w;
      else {
        const gap = prev ? Math.max(1, daysBetween(prev, date) - 1) : 1;
        const keep = (1 - TREND_ALPHA) ** gap;
        trend = w + (trend - w) * keep;
      }
      prev = date;
    }
    days.push({ date, weigh_ins: count, ...partial, trend_weight_kg: trend === null ? null : round(trend, 2) });
  }
  return days;
}

const round = (v: number, dp = 2) => Number(v.toFixed(dp));

/** Trend weight on or before `date` (the trend carries forward between weigh-ins). */
function trendAt(days: BodyDay[], date: Ymd): number | null {
  for (let i = days.length - 1; i >= 0; i--) if (days[i]!.date <= date && days[i]!.trend_weight_kg !== null) return days[i]!.trend_weight_kg;
  return null;
}

/** Least-squares slope of trend weight over the last 28 days, in kg per week. */
function weeklyRate(days: BodyDay[], end: Ymd): number | null {
  const from = addDays(end, -27);
  const pts = days.filter((d) => d.date >= from && d.trend_weight_kg !== null).map((d) => [daysBetween(from, d.date), d.trend_weight_kg!] as const);
  if (pts.length < 4 || pts[pts.length - 1]![0] - pts[0]![0] < 7) return null;
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p[0], 0) / n;
  const my = pts.reduce((a, p) => a + p[1], 0) / n;
  const sxx = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
  const sxy = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
  return sxx ? round((sxy / sxx) * 7, 2) : null;
}

function firstLast(days: BodyDay[], k: BodyKey): [number | null, number | null] {
  const vals = days.map((d) => d[k]).filter((v): v is number => v !== null);
  return [vals[0] ?? null, vals[vals.length - 1] ?? null];
}

export function summarize(entries: Entry[], days: BodyDay[], end: Ymd): BodySummary | null {
  const weighed = days.filter((d) => d.weight_kg !== null);
  if (!weighed.length) return null;
  const lastEntry = [...entries].reverse().find((e) => e.weight_kg !== null) ?? null;
  const lastDay = days[days.length - 1]!;
  const first = weighed[0]!;
  const min = weighed.reduce((a, d) => (d.weight_kg! < a.weight_kg! ? d : a));
  const max = weighed.reduce((a, d) => (d.weight_kg! > a.weight_kg! ? d : a));
  const latestTrend = trendAt(days, end);
  const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : round(a - b, 2));
  const [fat0, fat1] = firstLast(days, "fat_mass_kg");
  const [mus0, mus1] = firstLast(days, "muscle_mass_kg");
  const latestOf = (k: BodyKey) => [...days].reverse().find((d) => d[k] !== null)?.[k] ?? null;
  return {
    entries: entries.length,
    latest: {
      date: lastDay.date,
      timestamp: lastEntry?.timestamp ?? null,
      weight_kg: weighed[weighed.length - 1]!.weight_kg,
      trend_weight_kg: latestTrend,
      fat_ratio_pct: latestOf("fat_ratio_pct"),
      fat_mass_kg: latestOf("fat_mass_kg"),
      muscle_mass_kg: latestOf("muscle_mass_kg"),
      hydration_kg: latestOf("hydration_kg"),
      bone_mass_kg: latestOf("bone_mass_kg"),
    },
    first: { date: first.date, weight_kg: first.weight_kg },
    min: { date: min.date, weight_kg: min.weight_kg },
    max: { date: max.date, weight_kg: max.weight_kg },
    change_kg: diff(weighed[weighed.length - 1]!.weight_kg, first.weight_kg),
    trend_change_7d_kg: first.date <= addDays(end, -7) ? diff(latestTrend, trendAt(days, addDays(end, -7))) : null,
    trend_change_30d_kg: first.date <= addDays(end, -30) ? diff(latestTrend, trendAt(days, addDays(end, -30))) : null,
    weekly_rate_kg: weeklyRate(days, end),
    fat_mass_change_kg: diff(fat1, fat0),
    muscle_mass_change_kg: diff(mus1, mus0),
  };
}
