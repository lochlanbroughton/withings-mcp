import uPlot from "uplot";
import { escapeHtml } from "./format.ts";

export type ChartSeries = {
  label: string;
  /** A CSS variable name such as "--series-1", or any CSS color. */
  color: string;
  unit?: string;
  format?: (v: number) => string;
  paths?: "line" | "stepped" | "bars" | "points";
  fill?: boolean;
  width?: number;
  dash?: number[];
  /** Hide from the tooltip, for band edges. */
  hidden?: boolean;
  scale?: string;
};

export type ChartConfig = {
  /** Accessible name for the figure. */
  label: string;
  series: ChartSeries[];
  /** "time" means x values are epoch seconds. */
  x: "time" | "number";
  xFormat?: (v: number) => string;
  /** Axis tick labels; defaults to xFormat (the tooltip uses xFormat). */
  xAxisFormat?: (v: number) => string;
  yFormat?: (v: number) => string;
  yRange?: [number | null, number | null];
  /** Fill between two series, by index into `series` (0-based, excluding x). */
  bands?: { upper: number; lower: number; color?: string }[];
  /** Vertical marks at x values, like hard sessions. */
  markers?: { x: number; label: string }[];
  syncKey?: string;
  /** Tick spacing candidates for x, in x units (e.g. days in seconds for daily data). */
  xIncrs?: number[];
  /** IANA time zone for a "time" x axis; defaults to the browser's. */
  tz?: string;
  height?: number;
  /** Drag to zoom on x; called with the selected range, or null when reset by double-click. */
  onZoom?: (range: { min: number; max: number } | null) => void;
  onCursor?: (idx: number | null) => void;
};

const css = (el: Element, value: string) =>
  value.startsWith("--") ? getComputedStyle(el).getPropertyValue(value).trim() || "#888" : value;

// Show a point only where a value has gaps on both sides, so single readings don't vanish from a line.
const isolatedPoints = (u: uPlot, si: number) => {
  const ys = u.data[si] ?? [];
  const out: number[] = [];
  for (let i = 0; i < ys.length; i++) if (ys[i] != null && ys[i - 1] == null && ys[i + 1] == null) out.push(i);
  return out;
};

const defaultFormat = (v: number) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : String(Math.round(v * 10) / 10));

export class LineChart extends HTMLElement {
  #config: ChartConfig | null = null;
  #data: uPlot.AlignedData | null = null;
  #plot: uPlot | null = null;
  #tooltip: HTMLDivElement | null = null;
  #hover = false;
  #resize = new ResizeObserver(() => this.#fit());
  #theme = new MutationObserver(() => this.#render());

  set config(c: ChartConfig) {
    this.#config = c;
    this.#render();
  }
  get config(): ChartConfig | null {
    return this.#config;
  }
  set data(d: uPlot.AlignedData) {
    this.#data = d;
    if (this.#plot && this.#plot.series.length === d.length) this.#plot.setData(d);
    else this.#render();
  }
  get data(): uPlot.AlignedData | null {
    return this.#data;
  }
  get plot(): uPlot | null {
    return this.#plot;
  }

  setXRange(min: number, max: number) {
    this.#plot?.setScale("x", { min, max });
  }

  connectedCallback() {
    this.setAttribute("role", "img");
    this.addEventListener("mouseenter", this.#onEnter);
    this.addEventListener("mouseleave", this.#onLeave);
    this.#resize.observe(this);
    this.#theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
    this.#render();
  }

  disconnectedCallback() {
    this.#resize.disconnect();
    this.#theme.disconnect();
    this.removeEventListener("mouseenter", this.#onEnter);
    this.removeEventListener("mouseleave", this.#onLeave);
    this.#plot?.destroy();
    this.#plot = null;
  }

  #onEnter = () => {
    this.#hover = true;
  };
  #onLeave = () => {
    this.#hover = false;
    if (this.#tooltip) this.#tooltip.hidden = true;
  };

  #fit() {
    if (!this.#plot) return this.#render();
    const width = Math.floor(this.clientWidth);
    if (width > 0 && width !== this.#plot.width) this.#plot.setSize({ width, height: this.#config?.height ?? 160 });
  }

  #render() {
    const c = this.#config;
    const d = this.#data;
    if (!c || !d || !this.isConnected) return;
    const width = Math.floor(this.clientWidth);
    if (width <= 0) {
      // Drop a plot built from an older config, so the next visible render uses the current one.
      this.#plot?.destroy();
      this.#plot = null;
      return;
    }
    this.setAttribute("aria-label", c.label);
    this.#plot?.destroy();
    this.replaceChildren();

    const text = css(this, "--text-secondary");
    const grid = css(this, "--grid");
    const yFmt = c.yFormat ?? defaultFormat;
    const xFmt = c.xFormat ?? (c.x === "time" ? (v: number) => new Date(v * 1000).toLocaleDateString() : defaultFormat);
    const axis = { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid, width: 1 }, font: "11px system-ui, sans-serif" };

    const series: uPlot.Series[] = [
      {},
      ...c.series.map((s): uPlot.Series => {
        const color = css(this, s.color);
        const paths =
          s.paths === "stepped"
            ? uPlot.paths.stepped!({ align: 1 })
            : s.paths === "bars"
              ? uPlot.paths.bars!({ size: [0.7, 24], radius: 0.2 })
              : s.paths === "points"
                ? () => null
                : undefined;
        return {
          label: s.label,
          stroke: color,
          width: s.width ?? 2,
          dash: s.dash,
          fill: s.fill || s.paths === "bars" ? color + (s.paths === "bars" ? "" : "33") : undefined,
          paths,
          points:
            s.paths === "points"
              ? { show: true, size: 8, fill: color, stroke: css(this, "--surface-1"), width: 2 }
              : s.paths === "bars"
                ? { show: false }
                : { show: true, space: 0, filter: isolatedPoints, size: 6, fill: color, stroke: color },
          spanGaps: false,
          scale: s.scale ?? "y",
        };
      }),
    ];

    const bands: uPlot.Band[] = (c.bands ?? []).map((b) => ({
      series: [b.upper + 1, b.lower + 1],
      fill: css(this, b.color ?? "--band"),
    }));

    const markerPlugin: uPlot.Plugin = {
      hooks: {
        draw: [
          (u) => {
            if (!c.markers?.length) return;
            const ctx = u.ctx;
            ctx.save();
            ctx.strokeStyle = text;
            ctx.setLineDash([3, 3]);
            ctx.lineWidth = 1;
            for (const m of c.markers) {
              const px = Math.round(u.valToPos(m.x, "x", true));
              if (px < u.bbox.left || px > u.bbox.left + u.bbox.width) continue;
              ctx.beginPath();
              ctx.moveTo(px, u.bbox.top);
              ctx.lineTo(px, u.bbox.top + u.bbox.height);
              ctx.stroke();
            }
            ctx.restore();
          },
        ],
      },
    };

    const tooltipPlugin: uPlot.Plugin = {
      hooks: {
        init: (u) => {
          const tip = document.createElement("div");
          tip.className = "chart-tooltip";
          tip.hidden = true;
          u.over.appendChild(tip);
          this.#tooltip = tip;
        },
        setCursor: (u) => {
          const tip = this.#tooltip;
          const idx = u.cursor.idx;
          c.onCursor?.(idx ?? null);
          if (!tip) return;
          // With cursor sync every chart gets the cursor; only the hovered one shows a tooltip.
          if (!this.#hover || idx == null || u.cursor.left == null || u.cursor.left < 0) {
            tip.hidden = true;
            return;
          }
          const xv = u.data[0][idx]!;
          const rows = c.series
            .map((s, i) => {
              const v = u.data[i + 1]?.[idx];
              if (s.hidden || v == null) return "";
              const f = s.format ?? yFmt;
              const color = css(this, s.color);
              return `<div><span class="legend-swatch" style="background:${color}"></span>${s.label} <b>${f(v)}</b>${s.unit ? " " + s.unit : ""}</div>`;
            })
            .join("");
          const marker = c.markers?.find((m) => Math.abs(m.x - xv) < (c.x === "time" ? 43200 : 1e-9));
          tip.innerHTML = `<div class="muted">${xFmt(xv)}</div>${rows}${marker ? `<div class="muted">${escapeHtml(marker.label)}</div>` : ""}`;
          tip.hidden = false;
          const left = u.cursor.left!;
          const flip = left > u.over.clientWidth / 2;
          tip.style.left = flip ? "" : `${left + 12}px`;
          tip.style.right = flip ? `${u.over.clientWidth - left + 12}px` : "";
          tip.style.top = `4px`;
        },
      },
    };

    const opts: uPlot.Options = {
      width,
      height: c.height ?? 160,
      series,
      bands,
      plugins: [tooltipPlugin, markerPlugin],
      legend: { show: false },
      padding: [8, 16, 0, 0],
      tzDate: c.tz ? (ts) => uPlot.tzDate(new Date(ts * 1e3), c.tz!) : undefined,
      scales: {
        x: { time: c.x === "time" },
        y: c.yRange ? { range: (_u, min, max) => [c.yRange![0] ?? min, c.yRange![1] ?? max] } : {},
      },
      axes: [
        {
          ...axis,
          incrs: c.xIncrs,
          values:
            c.x === "time" && !c.xIncrs && !c.xAxisFormat ? undefined : (_u, vals) => vals.map((v) => (c.xAxisFormat ?? xFmt)(v)),
        },
        { ...axis, size: 44, values: (_u, vals) => vals.map((v) => yFmt(v)) },
      ],
      cursor: {
        sync: c.syncKey ? { key: c.syncKey, setSeries: false } : undefined,
        drag: { x: !!c.onZoom, y: false, setScale: !!c.onZoom },
        points: { size: 8 },
      },
      hooks: {
        setScale: [
          (u, key) => {
            if (key !== "x" || !c.onZoom) return;
            const { min, max } = u.scales.x ?? {};
            if (min == null || max == null) return;
            const full = u.data[0];
            const isFull = min <= full[0]! && max >= full[full.length - 1]!;
            c.onZoom(isFull ? null : { min, max });
          },
        ],
      },
    };
    this.#plot = new uPlot(opts, d, this);
  }
}

if (!customElements.get("line-chart")) customElements.define("line-chart", LineChart);

declare global {
  interface HTMLElementTagNameMap {
    "line-chart": LineChart;
  }
}
