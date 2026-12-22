import { createMcpHandler } from "@modelcontextprotocol/server";
import { buildServer } from "../../src/server/factory.ts";
import type { ServerDeps } from "../../src/server/register.ts";

/** Sends one JSON-RPC request through the real MCP HTTP handler, in process. Returns `result` (or throws on `error`). */
export async function rpc(deps: ServerDeps, method: string, params: Record<string, unknown> = {}): Promise<any> {
  const handler = createMcpHandler(() => buildServer(deps));
  const res = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const text = await res.text();
  const json = text.startsWith("{") ? JSON.parse(text) : JSON.parse(text.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
  if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error)}`);
  return json.result;
}

/** Calls a tool; returns the CallToolResult. */
export function callTool(deps: ServerDeps, name: string, args: Record<string, unknown> = {}) {
  return rpc(deps, "tools/call", { name, arguments: args });
}
