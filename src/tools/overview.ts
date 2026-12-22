import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import { BodySummary } from "../apps/contract.ts";
import { addDays } from "../lib/dates.ts";
import { bodyComposition } from "./body.ts";

const OverviewOutput = z.object({
  date: z.string(),
  time_zone: z.string(),
  body: BodySummary.nullable().describe("Body composition summary over the last 30 days"),
  days_since_last_weigh_in: z.number().nullable(),
  goal: z.object({ weight_kg: z.number(), to_go_kg: z.number().nullable() }).nullable(),
  steps: z.object({ today: z.number().nullable(), avg_7d: z.number().nullable() }).nullable().describe("Null when Withings records no activity"),
  devices: z.array(z.object({ model: z.string().nullable(), battery: z.string().nullable(), last_session: z.string().nullable() })),
  flags: z.array(z.string()).describe("Things worth mentioning: low battery, no recent weigh-in, fast weight change"),
  notes,
});

export function registerOverviewTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "withings_overview",
    title: "Withings overview",
    description:
      "One call for 'how am I doing': the latest weigh-in and body composition, trend change over 7 and 30 days, weekly rate, distance to the weight goal, " +
      "days since the last weigh-in, today's and 7-day average steps (if Withings records activity), device battery, and flags. " +
      "Start here for broad questions; use withings_body_composition_get for longer ranges and the chart.",
    input: z.object({}),
    output: OverviewOutput,
    handler: async (_args, { withings }) => {
      const tz = await withings.timeZone();
      const today = await withings.today();
      const [body, devices, activity] = await Promise.all([
        bodyComposition(withings, { range: "last_30_days" }),
        withings.devices().catch(() => []),
        withings.activity(addDays(today, -6), today).catch(() => []),
      ]);
      const last = body.summary?.latest.date ?? null;
      const since = last ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000) : null;
      const stepDays = activity.filter((a) => a.steps != null);
      const flags: string[] = [];
      for (const d of devices) if (d.battery === "low") flags.push(`${d.model ?? "A device"} battery is low.`);
      if (since === null) flags.push("No weigh-ins in the last 30 days.");
      else if (since >= 7) flags.push(`No weigh-in for ${since} days.`);
      const rate = body.summary?.weekly_rate_kg;
      if (rate != null && Math.abs(rate) >= 1) flags.push(`Trend weight is changing by ${rate > 0 ? "+" : ""}${rate} kg/week, which is fast.`);
      return {
        date: today,
        time_zone: tz,
        body: body.summary ?? null,
        days_since_last_weigh_in: since,
        goal: body.goal ?? null,
        steps: stepDays.length
          ? {
              today: activity.find((a) => a.date === today)?.steps ?? null,
              avg_7d: Math.round(stepDays.reduce((s, a) => s + (a.steps ?? 0), 0) / stepDays.length),
            }
          : null,
        devices: devices.map((d) => ({ model: d.model ?? null, battery: d.battery ?? null, last_session: d.last_session_date ? new Date(d.last_session_date * 1000).toISOString() : null })),
        flags,
      };
    },
  });
}
