import { startOfDayEpoch } from "../../src/withings/service.ts";

const TZ = "Australia/Sydney";

/** A Body+ weigh-in group at local 07:00 on `date`. */
export function group(grpid: number, date: string, weight: number, extra: Partial<Record<"fat" | "muscle" | "water" | "bone", number>> = {}) {
  const epoch = startOfDayEpoch(date, TZ) + 7 * 3600;
  const m = [{ type: 1, value: Math.round(weight * 1000), unit: -3 }];
  if (extra.fat !== undefined) m.push({ type: 6, value: Math.round(extra.fat * 10), unit: -1 }, { type: 8, value: Math.round(((weight * extra.fat) / 100) * 1000), unit: -3 });
  if (extra.muscle !== undefined) m.push({ type: 76, value: Math.round(extra.muscle * 100), unit: -2 });
  if (extra.water !== undefined) m.push({ type: 77, value: Math.round(extra.water * 100), unit: -2 });
  if (extra.bone !== undefined) m.push({ type: 88, value: Math.round(extra.bone * 100), unit: -2 });
  return { grpid, attrib: 0, date: epoch, created: epoch, category: 1, deviceid: "dev", measures: m };
}

