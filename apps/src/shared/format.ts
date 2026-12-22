export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "–";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

export function fmtHoursMinutes(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "–";
  const m = Math.round(seconds / 60);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function fmtNumber(v: number | null | undefined, digits = 0, unit = ""): string {
  if (v == null || !Number.isFinite(v)) return "–";
  const n = v.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  return unit ? `${n} ${unit}` : n;
}

/** Pace in seconds per km from metres per second. */
export function paceSecPerKm(mps: number | null | undefined): number | null {
  return mps != null && mps > 0.3 ? 1000 / mps : null;
}

export function fmtPace(secPerKm: number | null | undefined): string {
  if (secPerKm == null || !Number.isFinite(secPerKm)) return "–";
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} /km`;
}

export function fmtKm(m: number | null | undefined, digits = 2): string {
  return m == null ? "–" : fmtNumber(m / 1000, digits, "km");
}

/** "2026-12-11" → epoch seconds at local midnight, for uPlot time axes. */
export function dateToEpochSec(date: string): number {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, mo - 1, d).getTime() / 1000;
}

export function fmtDate(date: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }): string {
  return new Date(dateToEpochSec(date) * 1000).toLocaleDateString(undefined, opts);
}

export function addDays(date: string, days: number): string {
  const t = new Date(dateToEpochSec(date) * 1000);
  t.setDate(t.getDate() + days);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}

export function today(): string {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}
