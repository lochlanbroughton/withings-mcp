# MCP Apps

One single-file MCP App, `body` (weight and body composition trends). Built with ui-sdk Web Components and uPlot (one `<line-chart>` element), bridged with `@modelcontextprotocol/ext-apps`.

- **Contract:** `src/apps/contract.ts` holds the structuredContent shapes the app reads, the inputs it sends, and `APPS` (resource URI, file, tools). The server and the app both import it.
- **Build:** `npm run build:apps` writes `apps/dist/body.html`. The Worker serves it from ASSETS as `ui://withings/body`.
- **Local harness:** `npm run dev:apps`, then open `http://localhost:5173/harness/index.html`. It is a minimal MCP Apps host (AppBridge) that sends a tool result and answers tool calls from synthetic fixtures in `apps/fixtures/`.
- **Screenshots:** with the dev server on port 5199, `node apps/harness/shot.mjs body <light|dark> <dev|dist> [out.png]`.
- **Tests:** `tests/apps/*.test.ts` (jsdom; the bridge and charts are mocked).
