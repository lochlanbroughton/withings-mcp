import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";

export type ToolResult<T> = { ok: true; data: T } | { ok: false; error: string };

type CallToolResult = Awaited<ReturnType<App["callServerTool"]>>;

export function readResult<T>(result: CallToolResult | { structuredContent?: unknown; isError?: boolean; content?: unknown }): ToolResult<T> {
  if (result.isError) {
    const content = (result.content ?? []) as { type: string; text?: string }[];
    const text = content.find((c) => c.type === "text")?.text ?? "The tool returned an error.";
    return { ok: false, error: text };
  }
  if (result.structuredContent == null) return { ok: false, error: "The tool returned no structured data." };
  return { ok: true, data: result.structuredContent as T };
}

export type Host = {
  app: App;
  call<T>(name: string, args: Record<string, unknown>): Promise<ToolResult<T>>;
  context(text: string, structured?: Record<string, unknown>): void;
};

function applyContext(ctx: McpUiHostContext | undefined) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

// Handlers must be set before connect(), or the first tool result can be missed.
export async function connectHost(
  name: string,
  handlers: {
    onToolInput?: (args: Record<string, unknown>) => void;
    onToolResult: (result: CallToolResult, toolName: string | undefined) => void;
  },
): Promise<Host> {
  const app = new App({ name, version: "0.1.0" }, {}, { autoResize: true });
  app.ontoolinput = (p) => handlers.onToolInput?.((p.arguments ?? {}) as Record<string, unknown>);
  app.ontoolresult = (p) => handlers.onToolResult(p as CallToolResult, app.getHostContext()?.toolInfo?.tool.name);
  app.onhostcontextchanged = (ctx) => applyContext(ctx);
  app.onteardown = async () => ({});

  await app.connect();
  applyContext(app.getHostContext());

  return {
    app,
    async call<T>(toolName: string, args: Record<string, unknown>) {
      try {
        return readResult<T>(await app.callServerTool({ name: toolName, arguments: args }));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    context(text, structured) {
      app.updateModelContext({ content: [{ type: "text", text }], structuredContent: structured }).catch(() => {});
    },
  };
}
