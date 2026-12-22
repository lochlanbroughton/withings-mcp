import "../shared/styles.css";
import "./body.css";
import "@ui-sdk/web/segmented-control";
import "@ui-sdk/web/toggle";
import type { LineChart } from "../shared/chart.ts";
import "../shared/chart.ts";
import type { BodyCompResult } from "../../../src/apps/contract.ts";
import { connectHost, readResult, type Host } from "../shared/bridge.ts";
import { PRESET, RANGES, RANGE_LABEL, isBodyResult, rangeKeyOf, rangeText, type RangeKey } from "./data.ts";
import { chartSpecs, tableHtml, tilesHtml } from "./view.ts";

const TOOL = "withings_body_composition_get";
const root = document.getElementById("app")!;
root.innerHTML = `
  <header class="body-header">
    <div>
      <h1 class="body-title">Weight and body composition</h1>
      <p class="body-range muted" data-range-text>&nbsp;</p>
    </div>
    <div class="body-controls">
      <ui-segmented-control aria-label="Range">
        <ui-segmented-control-indicator></ui-segmented-control-indicator>
        ${RANGES.map((k) => `<ui-segmented-control-item value="${k}">${RANGE_LABEL[k]}</ui-segmented-control-item>`).join("")}
      </ui-segmented-control>
      <ui-toggle><button type="button">Table view</button></ui-toggle>
    </div>
  </header>
  <p class="body-status" role="status" data-status></p>
  <div data-content hidden>
    <div class="body-tiles" data-tiles></div>
    <div data-charts></div>
    <div class="table-wrap" data-table role="region" aria-label="Daily weight table" tabindex="0" hidden></div>
  </div>
`;

const $ = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const range = root.querySelector("ui-segmented-control")!;
const tableToggle = root.querySelector("ui-toggle")!;
const status = $("[data-status]");
const content = $("[data-content]");

let host: Host | null = null;
let current: BodyCompResult | null = null;
let request = 0;
let syncing = false;
let pendingInitial: Parameters<Parameters<typeof connectHost>[1]["onToolResult"]>[0] | null = null;

function setStatus(text: string, kind: "info" | "error" | "loading" = "info") {
  status.textContent = text;
  status.dataset.kind = kind;
  status.setAttribute("role", kind === "error" ? "alert" : "status");
  root.setAttribute("aria-busy", String(kind === "loading"));
}

function showTable(show: boolean) {
  $("[data-table]").hidden = !show;
  $("[data-charts]").hidden = show;
}

function syncRange(key: RangeKey | null) {
  if (!key || range.value === key) return;
  syncing = true;
  range.value = key;
  syncing = false;
}

function render(r: BodyCompResult) {
  current = r;
  const n = r.days.length;
  $("[data-range-text]").textContent = `${rangeText(r)} · ${n} ${n === 1 ? "day" : "days"} with a weigh-in`;
  syncRange(rangeKeyOf(r));
  if (!n || !r.summary) {
    content.hidden = true;
    setStatus("No weigh-ins in this range.");
    return;
  }
  setStatus("");
  content.hidden = false;
  $("[data-tiles]").innerHTML = tilesHtml(r);
  const specs = chartSpecs(r);
  const charts = $("[data-charts]");
  charts.innerHTML =
    `<p class="chart-note muted">The trend line smooths out day-to-day water swings; it is the better guide to real change.</p>` +
    specs
      .map(
        (s) => `<figure class="body-chart">
        <figcaption class="chart-title"><span>${s.title}</span>${s.legend ? `<span class="chart-legend" aria-hidden="true">${s.legend}</span>` : ""}</figcaption>
        <line-chart data-chart="${s.id}"></line-chart>
      </figure>`,
      )
      .join("");
  for (const s of specs) {
    const el = charts.querySelector<LineChart>(`line-chart[data-chart="${s.id}"]`)!;
    el.config = s.config;
    el.data = s.data;
  }
  $("[data-table]").innerHTML = tableHtml(r);
  showTable(tableToggle.pressed === true);
}

async function load(key: RangeKey, fromUser: boolean) {
  if (!host) return;
  const id = ++request;
  setStatus(`Loading ${RANGE_LABEL[key] === "All" ? "all weigh-ins" : `the last ${RANGE_LABEL[key]}`}…`, "loading");
  const res = await host.call<unknown>(TOOL, { range: PRESET[key] });
  if (id !== request) return;
  const r = res.ok && isBodyResult(res.data) ? res.data : null;
  if (!r) {
    const error = (res.ok ? "the tool returned an unexpected shape" : res.error).replace(/\.?$/, ".");
    if (current) {
      syncRange(rangeKeyOf(current));
      setStatus(`Couldn't load that range: ${error} Still showing the previous one.`, "error");
    } else {
      content.hidden = true;
      setStatus(`Couldn't load body composition: ${error}`, "error");
    }
    return;
  }
  render(r);
  if (fromUser)
    host.context(`User is viewing weight and body composition from ${r.start_date} to ${r.end_date}`, { start_date: r.start_date, end_date: r.end_date });
}

function handleInitial(result: NonNullable<typeof pendingInitial>) {
  request++;
  const res = readResult<unknown>(result);
  if (!res.ok) {
    current = null;
    content.hidden = true;
    setStatus(`Couldn't load body composition: ${res.error}`, "error");
    return;
  }
  if (isBodyResult(res.data)) render(res.data);
  else void load("90", false);
}

range.addEventListener("valuechange", (e) => {
  const key = String(e.detail.value) as RangeKey;
  if (!RANGES.includes(key) || syncing) return;
  void load(key, true);
});
tableToggle.addEventListener("pressedchange", (e) => showTable(e.detail.value === true));

setStatus("Waiting for data…", "loading");
connectHost("withings-body", {
  onToolResult: (result) => {
    if (host) handleInitial(result);
    else pendingInitial = result;
  },
})
  .then((h) => {
    host = h;
    if (pendingInitial) handleInitial(pendingInitial);
    pendingInitial = null;
  })
  .catch((err: unknown) => {
    setStatus(`Couldn't connect to the host: ${err instanceof Error ? err.message : String(err)}`, "error");
  });
