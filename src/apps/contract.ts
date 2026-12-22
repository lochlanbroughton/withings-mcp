// The structuredContent the MCP App reads, and the inputs it sends when it calls tools.
// The server's tool output schemas produce these shapes; the app imports only types from here.
import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const num = z.number().nullable();

// ---------- W1 body composition trends: withings_body_composition_get ----------

export const BODY_METRICS = [
  "weight_kg",
  "fat_ratio_pct",
  "fat_mass_kg",
  "fat_free_mass_kg",
  "muscle_mass_kg",
  "hydration_kg",
  "bone_mass_kg",
] as const;
export const BodyMetric = z.enum(BODY_METRICS);
export type BodyMetric = z.infer<typeof BodyMetric>;

export const BODY_PRESETS = ["last_30_days", "last_90_days", "last_365_days", "all"] as const;

export const BodyCompInput = z.object({
  range: z.enum(["last_7_days", "last_30_days", "last_90_days", "last_365_days", "all"]).optional(),
  start_date: date.optional(),
  end_date: date.optional(),
  response_format: z.enum(["concise", "detailed"]).optional(),
});
export type BodyCompInput = z.infer<typeof BodyCompInput>;

/** The last weigh-in of each day that has one. */
export const BodyDay = z.object({
  date,
  weigh_ins: z.number(),
  weight_kg: num,
  fat_ratio_pct: num,
  fat_mass_kg: num,
  fat_free_mass_kg: num,
  muscle_mass_kg: num,
  hydration_kg: num,
  bone_mass_kg: num,
  /** Exponentially smoothed weight (10% per day), which evens out water swings. */
  trend_weight_kg: num,
});
export type BodyDay = z.infer<typeof BodyDay>;

const Reading = z.object({ date: date.nullable(), weight_kg: num });

export const BodySummary = z.object({
  entries: z.number(),
  latest: z.object({
    date: date.nullable(),
    timestamp: z.string().nullable(),
    weight_kg: num,
    trend_weight_kg: num,
    fat_ratio_pct: num,
    fat_mass_kg: num,
    muscle_mass_kg: num,
    hydration_kg: num,
    bone_mass_kg: num,
  }),
  first: Reading,
  min: Reading,
  max: Reading,
  change_kg: num.describe("Latest minus first weigh-in in the range"),
  trend_change_7d_kg: num.describe("Change in trend weight over the last 7 days"),
  trend_change_30d_kg: num.describe("Change in trend weight over the last 30 days"),
  weekly_rate_kg: num.describe("Trend slope over the last 28 days, kg per week (negative = losing)"),
  fat_mass_change_kg: num,
  muscle_mass_change_kg: num,
});
export type BodySummary = z.infer<typeof BodySummary>;

export const BodyGoal = z.object({ weight_kg: z.number(), to_go_kg: num.describe("Latest trend weight minus goal") });

export const BodyCompResult = z.object({
  start_date: date,
  end_date: date,
  clamped: z.string().optional(),
  time_zone: z.string(),
  days: z.array(BodyDay).describe("Days with a weigh-in, oldest first"),
  summary: BodySummary.nullable(),
  goal: BodyGoal.nullable(),
  entries: z
    .array(
      z.object({
        timestamp: z.string().nullable(),
        date: date.nullable(),
        source: z.string(),
        weight_kg: num,
        fat_ratio_pct: num,
        fat_mass_kg: num,
        fat_free_mass_kg: num,
        muscle_mass_kg: num,
        hydration_kg: num,
        bone_mass_kg: num,
      }),
    )
    .optional()
    .describe("detailed only: every weigh-in"),
  notes: z.array(z.string()).optional(),
});
export type BodyCompResult = z.infer<typeof BodyCompResult>;

export const APPS = {
  body: { uri: "ui://withings/body", file: "body.html", tools: ["withings_body_composition_get"] },
} as const;
export type AppName = keyof typeof APPS;
