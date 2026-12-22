import type { BodyCompResult, BodyDay } from "../../../src/apps/contract.ts";
import { dateToEpochSec, fmtDate } from "../shared/format.ts";

export type RangeKey = "30" | "90" | "365" | "all";
export const RANGES: RangeKey[] = ["30", "90", "365", "all"];
export const RANGE_LABEL: Record<RangeKey, string> = { "30": "30 days", "90": "90 days", "365": "1 year", all: "All" };
export const PRESET: Record<RangeKey, "last_30_days" | "last_90_days" | "last_365_days" | "all"> = {
  "30": "last_30_days",
  "90": "last_90_days",
  "365": "last_365_days",
  all: "all",
};

export function isBodyResult(v: unknown): v is BodyCompResult {
  return !!v && typeof v === "object" && Array.isArray((v as BodyCompResult).days) && typeof (v as BodyCompResult).start_date === "string";
}

export function daysBetween(start: string, end: string): number {
  return Math.round((dateToEpochSec(end) - dateToEpochSec(start)) / 86400) + 1;
}

/** The range key a result corresponds to, for syncing the control. */
export function rangeKeyOf(r: BodyCompResult): RangeKey | null {
  const d = daysBetween(r.start_date, r.end_date);
  if (d === 30) return "30";
  if (d === 90) return "90";
  if (d === 365) return "365";
  return d > 365 ? "all" : null;
}

export function rangeText(r: BodyCompResult): string {
  const sameYear = r.start_date.slice(0, 4) === r.end_date.slice(0, 4);
  const start = fmtDate(r.start_date, sameYear ? { month: "short", day: "numeric" } : { dateStyle: "medium" });
  return `${start} – ${fmtDate(r.end_date, { dateStyle: "medium" })}`;
}

export type Metric = Exclude<keyof BodyDay, "date" | "weigh_ins">;

export function column(days: BodyDay[], key: Metric): (number | null)[] {
  return days.map((d) => d[key] ?? null);
}

export function hasAny(days: BodyDay[], key: Metric): boolean {
  return days.some((d) => d[key] != null);
}
