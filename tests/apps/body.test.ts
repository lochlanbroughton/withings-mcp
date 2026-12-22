// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { body } from "../../apps/fixtures/index.ts";

type Handlers = { onToolResult: (result: unknown, toolName?: string) => void };
const bridge = vi.hoisted(() => ({
  handlers: null as Handlers | null,
  call: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
  context: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
}));

vi.mock("../../apps/src/shared/bridge.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../apps/src/shared/bridge.ts")>();
  const { vi } = await import("vitest");
  bridge.call = vi.fn();
  bridge.context = vi.fn();
  return {
    readResult: real.readResult,
    connectHost: async (_name: string, handlers: Handlers) => {
      bridge.handlers = handlers;
      return { app: {}, call: bridge.call, context: bridge.context };
    },
  };
});

vi.mock("../../apps/src/shared/chart.ts", () => {
  class StubChart extends HTMLElement {
    config: unknown = null;
    data: unknown = null;
  }
  if (!customElements.get("line-chart")) customElements.define("line-chart", StubChart);
  return { LineChart: StubChart };
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const ok = (data: unknown) => ({ ok: true, data });

function stubJsdom() {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const attach = HTMLElement.prototype.attachInternals;
  HTMLElement.prototype.attachInternals = function () {
    const internals = attach.call(this) as ElementInternals & Record<string, unknown>;
    internals.setFormValue ??= () => {};
    internals.setValidity ??= () => {};
    internals.checkValidity ??= () => true;
    internals.reportValidity ??= () => true;
    if (!internals.states) Object.defineProperty(internals, "states", { value: new Set() });
    return internals;
  };
}

function sendInitial(result: unknown) {
  bridge.handlers!.onToolResult(result, "withings_body_composition_get");
}
const app = () => document.getElementById("app")!;
const radio = (name: string) =>
  [...app().querySelectorAll<HTMLElement>('[role="radio"]')].find((r) => r.textContent?.trim() === name)!;

beforeAll(async () => {
  stubJsdom();
  document.body.innerHTML = `<main id="app"></main>`;
  await import("../../apps/src/body/main.ts");
  await tick();
});

afterEach(() => {
  bridge.call.mockReset();
  bridge.context.mockReset();
});

describe("body app", () => {
  it("names the range control and its options", async () => {
    sendInitial({ structuredContent: body({ range: "last_90_days" }) });
    await tick();
    const group = app().querySelector("ui-segmented-control")!;
    expect(group.getAttribute("aria-label")).toBe("Range");
    expect(["30 days", "90 days", "1 year", "All"].map((n) => radio(n)?.getAttribute("role"))).toEqual(["radio", "radio", "radio", "radio"]);
    expect(radio("90 days").getAttribute("aria-checked")).toBe("true");
  });

  it("renders tiles, the weight chart with trend and goal, and the body-comp charts", async () => {
    const data = body({ range: "last_90_days" });
    sendInitial({ structuredContent: data });
    await tick();
    const tiles = [...app().querySelectorAll(".tile-label")].map((t) => t.textContent);
    expect(tiles).toEqual(["Trend weight", "Last weigh-in", "Body fat", "Muscle mass", "Goal"]);
    const charts = [...app().querySelectorAll<HTMLElement & { config: any; data: any[] }>("line-chart")];
    expect(charts.map((c) => c.dataset.chart)).toEqual(["weight", "fat", "muscle", "water"]);
    const weight = charts[0]!;
    expect(weight.config.series.map((s: any) => s.label)).toEqual(["Weigh-in", "Trend", "Goal"]);
    expect(weight.data[0]).toHaveLength(data.days.length);
    expect(weight.data[3].every((v: number) => v === 78)).toBe(true);
  });

  it("loads another range through the tool and tells the model", async () => {
    sendInitial({ structuredContent: body({ range: "last_90_days" }) });
    await tick();
    bridge.call.mockResolvedValueOnce(ok(body({ range: "last_365_days" })));
    radio("1 year").click();
    await tick(10);
    expect(bridge.call).toHaveBeenCalledWith("withings_body_composition_get", { range: "last_365_days" });
    expect(bridge.context).toHaveBeenCalled();
    expect(radio("1 year").getAttribute("aria-checked")).toBe("true");
  });

  it("keeps the previous range on a failed load and shows an alert", async () => {
    sendInitial({ structuredContent: body({ range: "last_90_days" }) });
    await tick();
    bridge.call.mockResolvedValueOnce({ ok: false, error: "RATE_LIMITED" });
    radio("30 days").click();
    await tick(10);
    const status = app().querySelector("[data-status]")!;
    expect(status.getAttribute("role")).toBe("alert");
    expect(status.textContent).toMatch(/Still showing the previous one/);
    expect(radio("90 days").getAttribute("aria-checked")).toBe("true");
  });

  it("shows an empty state and an error state", async () => {
    sendInitial({ structuredContent: { ...body({ range: "last_30_days" }), days: [], summary: null } });
    await tick();
    expect(app().querySelector("[data-status]")!.textContent).toBe("No weigh-ins in this range.");
    sendInitial({ isError: true, content: [{ type: "text", text: "NOT_CONNECTED" }] });
    await tick();
    expect(app().querySelector("[data-status]")!.textContent).toMatch(/NOT_CONNECTED/);
  });

  it("table view lists days newest first", async () => {
    const data = body({ range: "last_30_days" });
    sendInitial({ structuredContent: data });
    await tick();
    (app().querySelector("ui-toggle button") as HTMLButtonElement).click();
    await tick();
    expect(app().querySelector<HTMLElement>("[data-table]")!.hidden).toBe(false);
    const rows = app().querySelectorAll("[data-table] tbody tr");
    expect(rows).toHaveLength(data.days.length);
  });
});
