# Agent notes

## ui-sdk

The MCP Apps UI uses ui-sdk for Web Components (`@ui-sdk/web`, `@ui-sdk/core`). Importing a component's entry registers its tags, for example `import "@ui-sdk/web/dialog"`.

- Before using ui-sdk, follow the `ui-sdk` skill if it's installed (`.claude/skills/ui-sdk`).
- Read `node_modules/@ui-sdk/web/docs/llms.txt`.
- To build a new component, also search `node_modules/@ui-sdk/web/docs/core.md` by heading, and read `rendering.md` next to it.

## Worker gotchas

- `src/index.ts` may only export handlers and Durable Object classes; logic lives in `src/worker.ts`.
- No dynamic `import()` under `src/`: esbuild then lazy-wraps zod and the Worker fails at startup.

## Withings API

- Every call is a form-encoded POST with an `action`; errors come back as HTTP 200 with a non-zero `status` (`src/withings/client.ts` maps them).
- Refresh tokens rotate: the vault saves the new pair before returning a bearer. Never cache tokens anywhere else.
- Measures decode as `value × 10^unit` (`src/withings/meas.ts`).
- Withings asks for at most one poll per 10 minutes per user, so the service cache TTL is never below 10 minutes.
- Never print or commit real health data. Test fixtures are synthetic.
