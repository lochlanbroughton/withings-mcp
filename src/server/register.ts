import type { McpServer, CallToolResult } from "@modelcontextprotocol/server";
import { RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { toErrorPayload } from "../lib/errors.ts";
import { log } from "../lib/log.ts";
import type { WithingsService } from "../withings/service.ts";
import type { VaultApi } from "../vault/types.ts";
import type { Env } from "../env.ts";

/** What every tool handler gets besides its arguments. */
export interface ToolContext {
  env: Env;
  vault: VaultApi;
  /** Cached, rate-limit-aware Withings access, scoped to this tool call. */
  withings: WithingsService;
  cid: string;
}

/** Dependencies shared by all tools in one MCP request. */
export interface ServerDeps {
  env: Env;
  vault: VaultApi;
  cid: string;
  /** Builds a WithingsService for one tool call (tests inject a fake fetch here). */
  makeService(tool: string): WithingsService;
}

export interface ToolDef<I extends z.ZodObject, O extends z.ZodType> {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
  /** Returns the structuredContent. Throw WithingsError/ToolError for failures. */
  handler: (args: z.output<I>, ctx: ToolContext) => Promise<z.input<O>>;
  /** MCP Apps: `ui://` resource this tool renders in. */
  appUri?: string;
  /** Extra content items after the JSON text (e.g. a `resource_link`). */
  extraContent?: (structured: z.output<O>) => CallToolResult["content"];
  /** MCP Apps: `["app"]` hides the tool from the model. */
  visibility?: Array<"model" | "app">;
}

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** Applies the shared conventions: annotations, zod in/out, JSON text mirror, error mapping. */
export function defineTool<I extends z.ZodObject, O extends z.ZodType>(server: McpServer, deps: ServerDeps, def: ToolDef<I, O>) {
  const _meta: Record<string, unknown> = {};
  if (def.appUri || def.visibility) {
    _meta.ui = { ...(def.appUri ? { resourceUri: def.appUri } : {}), ...(def.visibility ? { visibility: def.visibility } : {}) };
    if (def.appUri) _meta[RESOURCE_URI_META_KEY] = def.appUri; // legacy key some hosts still read
  }
  return server.registerTool(
    def.name,
    {
      title: def.title,
      description: def.description,
      inputSchema: def.input,
      outputSchema: def.output,
      annotations: { title: def.title, ...ANNOTATIONS },
      ...(Object.keys(_meta).length ? { _meta } : {}),
    },
    (async (args: z.output<I>): Promise<CallToolResult> => {
      const t0 = Date.now();
      const withings = deps.makeService(def.name);
      try {
        const structured = (await def.handler(args, { env: deps.env, vault: deps.vault, withings, cid: deps.cid })) as Record<string, unknown>;
        const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(structured) }];
        if (def.extraContent) content.push(...def.extraContent(structured as z.output<O>));
        log({ cid: deps.cid, event: "tool", tool: def.name, status: "ok", latency_ms: Date.now() - t0 });
        return { content, structuredContent: structured };
      } catch (e) {
        const payload = toErrorPayload(e);
        if (payload.error.code === "INTERNAL") console.error(JSON.stringify({ cid: deps.cid, event: "tool.internal", tool: def.name, name: (e as Error)?.name }));
        log({ cid: deps.cid, event: "tool", tool: def.name, status: "error", code: payload.error.code, latency_ms: Date.now() - t0 });
        return { isError: true, content: [{ type: "text", text: JSON.stringify(payload) }] };
      }
    }) as never,
  );
}

/** Shared `response_format` input. */
export const responseFormat = z
  .enum(["concise", "detailed"])
  .default("concise")
  .describe("concise (default): curated fields. detailed: also includes the raw Withings objects");

/** Shared optional output field for clamped ranges and other caveats. */
export const notes = z.array(z.string()).optional().describe("Caveats, e.g. a clamped range");
