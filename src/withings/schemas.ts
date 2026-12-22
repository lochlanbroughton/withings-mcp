/**
 * Zod schemas for the Withings responses this server reads (from the OpenAPI spec embedded in
 * developer.withings.com/api-reference). Lenient on purpose: unknown keys pass through, every field the
 * server does not strictly need is optional, so an additive API change never breaks a tool.
 */
import { z } from "zod";

const n = z.number();
const s = z.string();

export const Measure = z.looseObject({ value: n, type: n, unit: n, algo: n.optional(), fm: n.optional() });

export const MeasureGroup = z.looseObject({
  grpid: n,
  attrib: n.optional(),
  date: n,
  created: n.optional(),
  modified: n.optional(),
  category: n.optional(),
  deviceid: s.nullable().optional(),
  hash_deviceid: s.nullable().optional(),
  measures: z.array(Measure),
  comment: s.nullable().optional(),
  timezone: s.optional(),
});
export type MeasureGroup = z.infer<typeof MeasureGroup>;

export const GetmeasBody = z.looseObject({
  updatetime: n.optional(),
  timezone: s.optional(),
  measuregrps: z.array(MeasureGroup).default([]),
  more: z.union([n, z.boolean()]).optional(),
  offset: n.optional(),
});
export type GetmeasBody = z.infer<typeof GetmeasBody>;

const numOrNull = n.nullable().optional();

export const ActivityDay = z.looseObject({
  date: s,
  timezone: s.optional(),
  deviceid: s.nullable().optional(),
  hash_deviceid: s.nullable().optional(),
  brand: n.optional(),
  is_tracker: z.boolean().optional(),
  steps: numOrNull,
  distance: numOrNull,
  elevation: numOrNull,
  soft: numOrNull,
  moderate: numOrNull,
  intense: numOrNull,
  active: numOrNull,
  calories: numOrNull,
  totalcalories: numOrNull,
  hr_average: numOrNull,
  hr_min: numOrNull,
  hr_max: numOrNull,
});
export type ActivityDay = z.infer<typeof ActivityDay>;

export const GetactivityBody = z.looseObject({
  activities: z.array(ActivityDay).default([]),
  more: z.union([n, z.boolean()]).optional(),
  offset: n.optional(),
});

export const Device = z.looseObject({
  type: s.optional(),
  model: s.optional(),
  model_id: n.optional(),
  battery: s.optional(),
  deviceid: s.optional(),
  hash_deviceid: s.optional(),
  timezone: s.optional(),
  last_session_date: n.nullable().optional(),
  first_session_date: n.nullable().optional(),
  fw: s.nullable().optional(),
  network_status: s.nullable().optional(),
});
export type Device = z.infer<typeof Device>;

export const GetdeviceBody = z.looseObject({ devices: z.array(Device).default([]) });

export const GetgoalsBody = z.looseObject({
  goals: z
    .looseObject({
      steps: numOrNull,
      sleep: numOrNull,
      weight: z.looseObject({ value: n, unit: n }).nullable().optional(),
    })
    .default({}),
});
