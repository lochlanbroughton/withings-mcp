import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import { BodyCompResult, BodyCompInput } from "../apps/contract.ts";
import { APPS } from "../apps/contract.ts";
import { addDays, daysBetween, resolveRange, toIsoWithOffset, type Ymd } from "../lib/dates.ts";
import { ToolError } from "../lib/errors.ts";
import { BODY_COMP_TYPES, BY_KEY, BY_TYPE, MEAS_KEYS, MEAS_TYPES, decode, sourceOf } from "../withings/meas.ts";
import { summarize, toDays, toEntries } from "../withings/normalize/body.ts";
import { localDate, type WithingsService } from "../withings/service.ts";

const YMD = /^\d{4}-\d{2}-\d{2}$/;
/** Withings launched connected scales in 2009: "all" starts here. */
export const ALL_START: Ymd = "2009-01-01";
/** Days fetched before the range so the smoothed trend is settled at its start. */
export const TREND_WARMUP_DAYS = 60;
const MAX_ENTRIES = 400;

type BodyRange = "last_7_days" | "last_30_days" | "last_90_days" | "last_365_days" | "all";

export function resolveBodyRange(input: { range?: BodyRange; start_date?: string; end_date?: string }, today: Ymd, defaultRange: BodyRange = "last_90_days") {
  if (input.start_date) return resolveRange({ start_date: input.start_date, end_date: input.end_date }, today);
  const end = input.end_date ?? today;
  const range = input.range ?? defaultRange;
  if (range === "all") return { start: ALL_START, end, days: daysBetween(ALL_START, end) };
  if (range === "last_365_days") return { start: addDays(end, -364), end, days: 365 };
  return resolveRange({ range, end_date: input.end_date }, today);
}

export async function bodyComposition(withings: WithingsService, input: z.output<typeof BodyCompInput>): Promise<z.input<typeof BodyCompResult>> {
  const tz = await withings.timeZone();
  const today = await withings.today();
  const r = resolveBodyRange(input, today);
  const fetchStart = r.start === ALL_START ? r.start : addDays(r.start, -TREND_WARMUP_DAYS);
  const [groups, goals] = await Promise.all([
    withings.measures(fetchStart, r.end, BODY_COMP_TYPES),
    withings.goals().catch(() => null),
  ]);
  const all = toEntries(groups, tz);
  const allDays = toDays(all);
  const entries = all.filter((e) => e.date >= r.start && e.date <= r.end);
  const days = allDays.filter((d) => d.date >= r.start && d.date <= r.end);
  const summary = summarize(entries, days, r.end);
  const goalKg = goals?.weight ? decode(goals.weight.value, goals.weight.unit) : null;
  const notesOut: string[] = [];
  if ("clamped" in r && r.clamped) notesOut.push(r.clamped.reason);
  if (!entries.length) notesOut.push("No weigh-ins in this range. Check withings_devices_get for when the scale last synced.");
  const out: z.input<typeof BodyCompResult> = {
    start_date: r.start === ALL_START && days.length ? days[0]!.date : r.start,
    end_date: r.end,
    time_zone: tz,
    days,
    summary,
    goal: goalKg !== null ? { weight_kg: goalKg, to_go_kg: summary?.latest.trend_weight_kg != null ? Number((summary.latest.trend_weight_kg - goalKg).toFixed(2)) : null } : null,
    ...(notesOut.length ? { notes: notesOut } : {}),
  };
  if (input.response_format === "detailed") {
    out.entries = entries.slice(-MAX_ENTRIES).map(({ epoch: _e, ...e }) => e);
    if (entries.length > MAX_ENTRIES) (out.notes ??= []).push(`Only the ${MAX_ENTRIES} most recent weigh-ins are listed; days and summary cover all.`);
  }
  return out;
}

const MeasurementsOutput = z.object({
  start_date: z.string(),
  end_date: z.string(),
  time_zone: z.string(),
  types: z.array(z.object({ key: z.string(), label: z.string(), unit: z.string() })),
  groups: z
    .array(
      z.object({
        timestamp: z.string().nullable(),
        date: z.string(),
        source: z.string().describe("device, device_ambiguous (not yet assigned to a user), manual or other"),
        values: z.record(z.string(), z.number()).describe("Decoded values keyed by type key, e.g. weight_kg"),
      }),
    )
    .describe("Measurement groups (one weigh-in = one group), oldest first"),
  count: z.number(),
  notes,
});

export function registerBodyTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "withings_body_composition_get",
    title: "Weight & body composition",
    description: [
      "Weight and body composition from the Withings scale for a range (default last_90_days; presets last_7_days, last_30_days, last_90_days, last_365_days, all; or start_date/end_date).",
      "`days`: the last weigh-in of each day with weight_kg, fat_ratio_pct, fat_mass_kg, fat_free_mass_kg, muscle_mass_kg, hydration_kg (water mass) and bone_mass_kg,",
      "plus trend_weight_kg, an exponentially smoothed weight (10% per day) that evens out day-to-day water swings: prefer it when judging progress.",
      "`summary`: latest values, first/min/max weight, change_kg, trend change over 7 and 30 days, weekly_rate_kg (trend slope over 28 days), fat and muscle mass change.",
      "`goal`: target weight from the Withings app and how far the trend is from it. response_format 'detailed' adds every weigh-in.",
      "Shows an interactive chart where the host supports MCP Apps.",
    ].join(" "),
    input: BodyCompInput.extend({
      range: BodyCompInput.shape.range.describe("Preset range ending today (account timezone). Ignored when start_date is given."),
      start_date: z.string().regex(YMD).optional().describe("Inclusive start, YYYY-MM-DD"),
      end_date: z.string().regex(YMD).optional().describe("Inclusive end, YYYY-MM-DD (defaults to today)"),
    }),
    output: BodyCompResult,
    appUri: APPS.body.uri,
    handler: (args, { withings }) => bodyComposition(withings, args),
  });

  defineTool(server, deps, {
    name: "withings_measurements_get",
    title: "Withings measurements",
    description: [
      "Raw Withings measurements of any type for a range (default last_30_days, presets as in withings_body_composition_get), decoded to real units.",
      `types: any of ${MEAS_TYPES.map((m) => `${m.key} (${m.unit})`).join(", ")}. Default: everything a scale measures.`,
      "Which types have data depends on the devices (a Body+ measures weight, fat, muscle, water and bone; heart pulse, vascular age and visceral fat need other scales and some need a paid Withings API plan).",
      "Use withings_body_composition_get for weight trends; use this for other types or exact readings.",
    ].join(" "),
    input: z.object({
      types: z.array(z.enum(MEAS_KEYS)).min(1).max(30).optional().describe("Measure type keys; default: all scale types"),
      range: z.enum(["last_7_days", "last_30_days", "last_90_days", "last_365_days", "all"]).optional().describe("Preset range ending today. Ignored when start_date is given."),
      start_date: z.string().regex(YMD).optional().describe("Inclusive start, YYYY-MM-DD"),
      end_date: z.string().regex(YMD).optional().describe("Inclusive end, YYYY-MM-DD (defaults to today)"),
      include_goals: z.boolean().optional().describe("Also return objectives set in the app (Withings category 2) instead of real measures"),
    }),
    output: MeasurementsOutput,
    handler: async (args, { withings }) => {
      const tz = await withings.timeZone();
      const r = resolveBodyRange(args, await withings.today(), "last_30_days");
      const types = (args.types ?? MEAS_TYPES.filter((m) => m.scale).map((m) => m.key)).map((k) => BY_KEY.get(k)!);
      if (!types.length) throw new ToolError("BAD_PARAMS", "No valid measure types");
      const groups = await withings.measures(r.start, r.end, types.map((t) => t.type), { category: args.include_goals ? 2 : 1 });
      const wanted = new Set(types.map((t) => t.type));
      const rows = groups
        .map((g) => {
          const values: Record<string, number> = {};
          for (const m of g.measures) if (wanted.has(m.type)) values[BY_TYPE.get(m.type)!.key] = decode(m.value, m.unit);
          return { timestamp: toIsoWithOffset(g.date * 1000, tz), date: localDate(g.date, tz), source: sourceOf(g.attrib), values };
        })
        .filter((g) => Object.keys(g.values).length);
      const out: z.input<typeof MeasurementsOutput> = {
        start_date: r.start,
        end_date: r.end,
        time_zone: tz,
        types: types.map((t) => ({ key: t.key, label: t.label, unit: t.unit })),
        groups: rows.slice(-MAX_ENTRIES),
        count: rows.length,
      };
      const n: string[] = [];
      if ("clamped" in r && r.clamped) n.push(r.clamped.reason);
      if (rows.length > MAX_ENTRIES) n.push(`Only the ${MAX_ENTRIES} most recent groups are listed; count covers all.`);
      if (!rows.length) n.push("No measurements of these types in this range.");
      if (n.length) out.notes = n;
      return out;
    },
  });
}
