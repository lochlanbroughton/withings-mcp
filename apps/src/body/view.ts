import type uPlot from "uplot";
import type { BodyCompResult } from "../../../src/apps/contract.ts";
import type { ChartConfig } from "../shared/chart.ts";
import { dateToEpochSec, fmtDate, fmtNumber } from "../shared/format.ts";
import { column, hasAny, type Metric } from "./data.ts";

function signed(v: number, digits = 1, unit = "kg"): string {
  const r = Number(v.toFixed(digits));
  return r === 0 ? `±0 ${unit}` : `${r > 0 ? "+" : "−"}${fmtNumber(Math.abs(r), digits)} ${unit}`;
}

function tile(label: string, value: string, unit: string, notes: string[]): string {
  return `<div class="tile">
    <div class="tile-label">${label}</div>
    <div class="tile-value">${value}${unit && value !== "–" ? `<span class="tile-unit"> ${unit}</span>` : ""}</div>
    ${notes.map((n) => `<div class="tile-note muted">${n}</div>`).join("")}
  </div>`;
}

export function tilesHtml(r: BodyCompResult): string {
  const s = r.summary;
  if (!s) return "";
  const l = s.latest;
  const tiles: string[] = [];
  tiles.push(
    tile("Trend weight", fmtNumber(l.trend_weight_kg, 1), "kg", [
      s.weekly_rate_kg != null ? `${signed(s.weekly_rate_kg, 2)} per week` : "Not enough weigh-ins for a rate",
      ...(s.trend_change_30d_kg != null ? [`${signed(s.trend_change_30d_kg)} over 30 days`] : []),
    ]),
  );
  tiles.push(tile("Last weigh-in", fmtNumber(l.weight_kg, 1), "kg", [l.date ? `on ${fmtDate(l.date)}` : ""]));
  if (l.fat_ratio_pct != null)
    tiles.push(tile("Body fat", fmtNumber(l.fat_ratio_pct, 1), "%", s.fat_mass_change_kg != null ? [`Fat mass ${signed(s.fat_mass_change_kg)} in range`] : []));
  if (l.muscle_mass_kg != null)
    tiles.push(tile("Muscle mass", fmtNumber(l.muscle_mass_kg, 1), "kg", s.muscle_mass_change_kg != null ? [`${signed(s.muscle_mass_change_kg)} in range`] : []));
  if (r.goal)
    tiles.push(
      tile("Goal", fmtNumber(r.goal.weight_kg, 1), "kg", [
        r.goal.to_go_kg == null ? "" : Math.abs(r.goal.to_go_kg) < 0.1 ? "On target" : `${fmtNumber(Math.abs(r.goal.to_go_kg), 1)} kg ${r.goal.to_go_kg > 0 ? "to lose" : "to gain"}`,
      ]),
    );
  return tiles.join("");
}

export type ChartSpec = { id: string; title: string; legend?: string; config: ChartConfig; data: uPlot.AlignedData };

export function chartSpecs(r: BodyCompResult): ChartSpec[] {
  const days = r.days;
  const x = days.map((d) => dateToEpochSec(d.date));
  const long = days.length > 1 && x[x.length - 1]! - x[0]! > 200 * 86400;
  const xFormat = (v: number) => new Date(v * 1000).toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
  const xAxisFormat = (v: number) => new Date(v * 1000).toLocaleDateString(undefined, long ? { month: "short", year: "2-digit" } : { month: "short", day: "numeric" });
  const xIncrs = [1, 2, 7, 14, 28, 61, 91, 182, 365].map((d) => d * 86400);
  const base = { x: "time" as const, xFormat, xAxisFormat, xIncrs, syncKey: "body", height: 160 };
  const col = (k: Metric) => column(days, k);
  const specs: ChartSpec[] = [];
  const kg = (v: number) => fmtNumber(v, 1); // one decimal; the unit is added by the tooltip

  const goal = r.goal?.weight_kg ?? null;
  specs.push({
    id: "weight",
    title: "Weight (kg)",
    legend: [`<span class="key key-dot"></span>Weigh-ins`, `<span class="key key-line"></span>Trend`, goal != null ? `<span class="key key-goal"></span>Goal` : ""].join(""),
    config: {
      ...base,
      height: 200,
      label: "Weight in kilograms: daily weigh-ins as points, the smoothed trend as a line" + (goal != null ? ", and the goal weight" : ""),
      yFormat: (v) => fmtNumber(v, 1),
      series: [
        { label: "Weigh-in", color: "--series-1", paths: "points", unit: "kg", format: kg },
        { label: "Trend", color: "--series-1", unit: "kg", format: kg, width: 2 },
        ...(goal != null ? [{ label: "Goal", color: "--text-secondary", unit: "kg", width: 1, dash: [4, 4], format: kg }] : []),
      ],
    },
    data: [x, col("weight_kg"), col("trend_weight_kg"), ...(goal != null ? [days.map(() => goal)] : [])],
  });

  if (hasAny(days, "fat_ratio_pct"))
    specs.push({
      id: "fat",
      title: "Body fat (%)",
      config: { ...base, label: "Body fat percentage", series: [{ label: "Body fat", color: "--series-2", unit: "%", format: kg }] },
      data: [x, col("fat_ratio_pct")],
    });

  if (hasAny(days, "muscle_mass_kg"))
    specs.push({
      id: "muscle",
      title: "Muscle mass (kg)",
      config: { ...base, label: "Muscle mass in kilograms", series: [{ label: "Muscle", color: "--series-3", unit: "kg", format: kg }] },
      data: [x, col("muscle_mass_kg")],
    });

  if (hasAny(days, "hydration_kg"))
    specs.push({
      id: "water",
      title: "Water mass (kg)",
      config: { ...base, label: "Body water mass in kilograms", series: [{ label: "Water", color: "--series-7", unit: "kg", format: kg }] },
      data: [x, col("hydration_kg")],
    });
  return specs;
}

export function tableHtml(r: BodyCompResult): string {
  const n = (v: number | null | undefined, d = 1) => fmtNumber(v, d);
  const body = [...r.days]
    .reverse()
    .map(
      (d) => `<tr>
      <th scope="row">${fmtDate(d.date, { weekday: "short", month: "short", day: "numeric", year: "numeric" })}</th>
      <td>${n(d.weight_kg)}</td>
      <td>${n(d.trend_weight_kg)}</td>
      <td>${n(d.fat_ratio_pct)}</td>
      <td>${n(d.fat_mass_kg)}</td>
      <td>${n(d.muscle_mass_kg)}</td>
      <td>${n(d.hydration_kg)}</td>
      <td>${n(d.bone_mass_kg)}</td>
    </tr>`,
    )
    .join("");
  return `<table class="data">
    <caption class="sr-only">Daily weight and body composition, newest first</caption>
    <thead><tr>
      <th scope="col">Date</th><th scope="col">Weight kg</th><th scope="col">Trend kg</th><th scope="col">Fat %</th>
      <th scope="col">Fat kg</th><th scope="col">Muscle kg</th><th scope="col">Water kg</th><th scope="col">Bone kg</th>
    </tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}
