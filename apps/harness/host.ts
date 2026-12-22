// A minimal MCP Apps host: loads an app in an iframe, sends it a tool result, and answers its tool calls from fixtures.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { tools } from "../fixtures/index.ts";

const initial: Record<string, { tool: string; args: Record<string, unknown> }> = {
  body: { tool: "withings_body_composition_get", args: { range: "last_90_days" } },
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const frame = $<HTMLIFrameElement>("frame");
const log = (msg: string) => {
  $("log").textContent = `${new Date().toLocaleTimeString()} ${msg}\n` + $("log").textContent;
  (window as any).__hostLog = [...((window as any).__hostLog ?? []), msg];
};
let bridge: AppBridge | null = null;

const params = new URLSearchParams(location.search);
$<HTMLSelectElement>("app").value = params.get("app") ?? "body";
$<HTMLSelectElement>("source").value = params.get("source") ?? "dev";
$<HTMLInputElement>("dark").checked = params.get("theme") === "dark";

async function load() {
  const app = $<HTMLSelectElement>("app").value;
  const source = $<HTMLSelectElement>("source").value;
  const dark = $<HTMLInputElement>("dark").checked;
  document.body.classList.toggle("dark", dark);
  await bridge?.close().catch(() => {});
  (window as any).__ready = false;
  frame.src = source === "dist" ? `/dist/${app}.html` : `/${app}.html`;
  await new Promise((r) => frame.addEventListener("load", r, { once: true }));

  const { tool, args } = initial[app]!;
  bridge = new AppBridge(null, { name: "withings-harness", version: "0.0.0" }, { serverTools: {}, logging: {}, updateModelContext: { text: {} }, message: { text: {} } } as any, {
    hostContext: {
      theme: dark ? "dark" : "light",
      displayMode: "inline",
      locale: "en-AU",
      timeZone: "Australia/Sydney",
      toolInfo: { tool: { name: tool, inputSchema: { type: "object" } } },
      containerDimensions: { maxHeight: 2000, width: frame.clientWidth },
    },
  } as any);
  bridge.oncalltool = async (p) => {
    log(`tools/call ${p.name} ${JSON.stringify(p.arguments)}`);
    await new Promise((r) => setTimeout(r, 150));
    const handler = tools[p.name];
    if (!handler) return { content: [{ type: "text", text: `Unknown tool ${p.name}` }], isError: true };
    return handler(p.arguments ?? {}) as any;
  };
  bridge.onupdatemodelcontext = async (p) => {
    log(`ui/update-model-context ${JSON.stringify(p.content ?? p.structuredContent)}`);
    return {};
  };
  bridge.onmessage = async (p) => {
    log(`ui/message ${JSON.stringify(p.content)}`);
    return {};
  };
  bridge.onsizechange = (p) => {
    if (p.height) frame.style.height = `${Math.ceil(p.height)}px`;
  };
  bridge.onloggingmessage = (p) => log(`log ${JSON.stringify(p.data)}`);
  bridge.oninitialized = async () => {
    log(`initialized; sending ${tool}`);
    await bridge!.sendToolInput({ arguments: args });
    await bridge!.sendToolResult(tools[tool]!(args) as any);
    (window as any).__ready = true;
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
}

for (const id of ["app", "source", "dark"]) $(id).addEventListener("change", load);
$<HTMLInputElement>("width").addEventListener("input", (e) => {
  frame.style.maxWidth = `${(e.target as HTMLInputElement).value}px`;
});
void load();
