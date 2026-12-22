import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import { resolveBodyRange } from "./body.ts";
import type { ActivityDay } from "../withings/schemas.ts";

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 365;
const num = z.number().nullable();

const ActivityOutput = z.object({
  start_date: z.string(),
  end_date: z.string(),
  days: z.array(
    z.object({
      date: z.string(),
      steps: num,
      distance_m: num,
      floors: num.describe("Elevation climbed, in floors"),
      soft_min: num.describe("Light activity, minutes"),
      moderate_min: num,
      intense_min: num,
      active_kcal: num,
      total_kcal: num,
      hr_avg_bpm: num,
      hr_min_bpm: num,
      hr_max_bpm: num,
      source: z.string().nullable().describe("tracker (a Withings watch) or app (phone steps in the Withings app)"),
    }),
  ),
  totals: z.object({ days_with_data: z.number().describe("Days with step data"), steps: z.number(), avg_steps: num, distance_m: z.number(), active_kcal: z.number() }),
  notes,
});

/**
 * Withings reports steps 0 and distance 0 on days it counted no steps at all (for example phone step counting
 * is off), even when floors or heart rate exist. A truly step-free day is implausible, so 0/0 means "not recorded".
 */
export function stepsRecorded(a: Pick<ActivityDay, "steps" | "distance">): boolean {
  return a.steps != null && (a.steps > 0 || (a.distance ?? 0) > 0);
}

const min = (s: number | null | undefined) => (s == null ? null : Math.round(s / 60));
const n = (v: number | null | undefined) => (v == null ? null : v);

export function registerActivityTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "withings_activity_daily_get",
    title: "Withings daily activity",
    description:
      "Daily activity aggregated by Withings for a range (default last_30_days, up to 365 days): steps, distance (m), floors, light/moderate/intense minutes, " +
      "active and total calories and heart rate when a watch measured it. With only a scale, this has data only if the Withings app counts phone steps; " +
      "an empty result is normal then.",
    input: z.object({
      range: z.enum(["last_7_days", "last_30_days", "last_90_days", "last_365_days"]).optional().describe("Preset range ending today. Ignored when start_date is given."),
      start_date: z.string().regex(YMD).optional().describe("Inclusive start, YYYY-MM-DD"),
      end_date: z.string().regex(YMD).optional().describe("Inclusive end, YYYY-MM-DD (defaults to today)"),
    }),
    output: ActivityOutput,
    handler: async (args, { withings }) => {
      const r0 = resolveBodyRange(args, await withings.today(), "last_30_days");
      const clamped = r0.days > MAX_DAYS;
      const start = clamped ? new Date(Date.parse(`${r0.end}T00:00:00Z`) - (MAX_DAYS - 1) * 86_400_000).toISOString().slice(0, 10) : r0.start;
      const rows = await withings.activity(start, r0.end);
      let noSteps = 0;
      const days = rows.map((a) => {
        const unrecorded = a.steps === 0 && !a.distance;
        if (unrecorded) noSteps++;
        return {
          date: a.date,
          steps: unrecorded ? null : n(a.steps),
          distance_m: unrecorded ? null : n(a.distance),
          floors: n(a.elevation),
          soft_min: min(a.soft),
          moderate_min: min(a.moderate),
          intense_min: min(a.intense),
          active_kcal: n(a.calories),
          total_kcal: n(a.totalcalories),
          hr_avg_bpm: n(a.hr_average),
          hr_min_bpm: n(a.hr_min),
          hr_max_bpm: n(a.hr_max),
          source: a.is_tracker === true ? "tracker" : a.is_tracker === false ? "app" : null,
        };
      });
      const withSteps = days.filter((d) => d.steps != null);
      const sum = (k: "steps" | "distance_m" | "active_kcal") => days.reduce((a, d) => a + (d[k] ?? 0), 0);
      const out: z.input<typeof ActivityOutput> = {
        start_date: start,
        end_date: r0.end,
        days,
        totals: {
          days_with_data: withSteps.length,
          steps: sum("steps"),
          avg_steps: withSteps.length ? Math.round(sum("steps") / withSteps.length) : null,
          distance_m: Math.round(sum("distance_m")),
          active_kcal: Math.round(sum("active_kcal")),
        },
      };
      const nn: string[] = [];
      if (clamped) nn.push(`Range limited to the most recent ${MAX_DAYS} days`);
      if (noSteps)
        nn.push(
          `No step data on ${noSteps} of ${days.length} days (Withings reported 0 steps and 0 distance); steps are null there, not zero. ` +
            "Step counting may be off in the Withings app.",
        );
      if (!days.length) nn.push("No activity data. A scale alone records none; phone step counting in the Withings app or a Withings watch is needed.");
      if (nn.length) out.notes = nn;
      return out;
    },
  });
}
