import { z } from "zod";

export type Ymd = string; // YYYY-MM-DD

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const PRESETS = ["today", "yesterday", "last_7_days", "last_30_days", "last_90_days"] as const;
export type Preset = (typeof PRESETS)[number];

/** A single day: `YYYY-MM-DD`, `today` or `yesterday`, in the profile's timezone. */
export const DateInput = z
  .union([z.string().regex(YMD), z.enum(["today", "yesterday"])])
  .describe("A date as YYYY-MM-DD, or 'today' / 'yesterday' (profile timezone)");

/** A range: either a preset or explicit start/end. */
export const RangeInput = {
  range: z
    .enum(PRESETS)
    .optional()
    .describe("Preset range ending today (profile timezone). Ignored when start_date is given."),
  start_date: z.string().regex(YMD).optional().describe("Inclusive start, YYYY-MM-DD"),
  end_date: z.string().regex(YMD).optional().describe("Inclusive end, YYYY-MM-DD (defaults to today)"),
};

/** Today's calendar date in an IANA timezone. */
export function todayIn(timeZone: string | undefined, now = new Date()): Ymd {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function addDays(d: Ymd, n: number): Ymd {
  const t = Date.parse(`${d}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Inclusive day count between two dates. */
export function daysBetween(from: Ymd, to: Ymd): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

export function eachDay(from: Ymd, to: Ymd): Ymd[] {
  const out: Ymd[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function resolveDate(input: string | undefined, today: Ymd): Ymd {
  if (!input || input === "today") return today;
  if (input === "yesterday") return addDays(today, -1);
  return input;
}

export interface ResolvedRange {
  start: Ymd;
  end: Ymd;
  days: number;
  /** Set when the requested range was shortened to `maxDays`. */
  clamped?: { requested_start: Ymd; reason: string };
}

/**
 * Resolves preset / explicit inputs to an inclusive range. When longer than `maxDays`, keeps the most
 * recent `maxDays` and says so in `clamped` (tools surface it as a note).
 */
export function resolveRange(
  input: { range?: Preset; start_date?: string; end_date?: string },
  today: Ymd,
  opts: { defaultPreset?: Preset; maxDays?: number } = {},
): ResolvedRange {
  let start: Ymd;
  let end: Ymd = input.end_date ?? today;
  if (input.start_date) start = input.start_date;
  else {
    const preset = input.range ?? opts.defaultPreset ?? "last_7_days";
    end = input.end_date ?? today;
    switch (preset) {
      case "today":
        start = end;
        break;
      case "yesterday":
        end = addDays(today, -1);
        start = end;
        break;
      case "last_7_days":
        start = addDays(end, -6);
        break;
      case "last_30_days":
        start = addDays(end, -29);
        break;
      case "last_90_days":
        start = addDays(end, -89);
        break;
    }
  }
  if (start > end) [start, end] = [end, start];
  const days = daysBetween(start, end);
  if (opts.maxDays && days > opts.maxDays) {
    const clampedStart = addDays(end, -(opts.maxDays - 1));
    return {
      start: clampedStart,
      end,
      days: opts.maxDays,
      clamped: { requested_start: start, reason: `Range limited to the most recent ${opts.maxDays} days` },
    };
  }
  return { start, end, days };
}

/** Splits an inclusive range into consecutive chunks of at most `maxDays`. */
export function chunkRange(start: Ymd, end: Ymd, maxDays: number): Array<{ start: Ymd; end: Ymd }> {
  const out: Array<{ start: Ymd; end: Ymd }> = [];
  for (let s = start; s <= end; s = addDays(s, maxDays)) {
    const e = addDays(s, maxDays - 1);
    out.push({ start: s, end: e < end ? e : end });
  }
  return out;
}

/** Epoch ms → ISO 8601 with offset in `timeZone`. */
export function toIsoWithOffset(epochMs: number | null | undefined, timeZone: string | undefined): string | null {
  if (epochMs === null || epochMs === undefined || !Number.isFinite(epochMs)) return null;
  const d = new Date(epochMs);
  const tz = timeZone || "UTC";
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
    const local = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
    const offMin = Math.round((local - Math.floor(epochMs / 1000) * 1000) / 60_000);
    const sign = offMin >= 0 ? "+" : "-";
    const abs = Math.abs(offMin);
    const off = `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${off}`;
  } catch {
    return d.toISOString();
  }
}
