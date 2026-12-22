# Withings MCP: plan

A personal, single-user remote MCP server on Cloudflare Workers that exposes Withings scale data to claude.ai, Claude Desktop and Claude Code. It is a sibling of `garmin-mcp`, built on the same stack, as a separate Worker.

- Tool surface and the MCP App: [TOOLS.md](TOOLS.md)
- Deploying: [DEPLOY.md](DEPLOY.md)

## Scope (v1)

- **Data source:** the official Withings Public API, free plan, 3-legged OAuth 2.0. Read-only.
- **Devices:** smart scales (Body+). Weight and body composition are the core; activity is included because the Withings app can count phone steps.
- **Deferred until a device needs them:** sleep (Sleep v2 has real per-epoch states), blood pressure, ECG, workouts, temperature. Advanced biomarkers need a paid plan.
- **Tools:** 7 read-only tools, 2 prompts, 1 MCP App (weight and body composition trends).

## Architecture

| Component | Role |
| --- | --- |
| Worker `src/index.ts` → `src/worker.ts` | `OAuthProvider` wraps everything. `/mcp` goes to `createMcpHandler(factory)`. The default handler serves `/authorize`, `/admin/*`, `/withings/callback` and `/healthz`. |
| MCP server factory | A fresh `McpServer` per request (stateless). |
| `WithingsVault` DO (SQLite, `idFromName("withings")`) | The encrypted client secret, the encrypted access and refresh tokens, single-use connect state, health state, the response cache and the login lockout. |
| `OAUTH_KV` | OAuthProvider clients, grants and tokens (hashed). |
| Rate limiter bindings | `/authorize`, `/admin` and `/mcp`. |
| Cron `0 6 * * *` | Refresh-token rotation, cache GC, OAuth token purge. |
| `ASSETS` | The MCP App single-file HTML bundle. |

## Withings OAuth

- `/admin` → **Connect Withings** creates a single-use state in the vault (10 minutes) and a signed `SameSite=Lax` cookie bound to it, then redirects to `account.withings.com/oauth2_user/authorize2`.
- `/withings/callback` checks the cookie against the state, consumes the state, and exchanges the code (valid 30 s) at `wbsapi.withings.net/v2/oauth2` (`action=requesttoken`).
- Access tokens last 3 h and are refreshed on demand with a single-flight lock. Refresh tokens last 1 year and **rotate**: the old one stops working 8 h after a new one is issued, so the vault writes the new pair before anything uses it. A generation counter stops a stale refresh from overwriting a newer one.
- A refused refresh sets `reauth_required` and keeps the tokens for diagnosis; **Reconnect** in `/admin` fixes it.

## API handling

- Every call is a form-encoded POST with `action`. HTTP is always 200; the body `status` carries errors. Token errors (100–102, 200, 214, 277, 342, 343, 401, 2553, 2555) force one refresh and then report `REAUTH_REQUIRED`; 601 is `RATE_LIMITED`; parameter errors are `BAD_PARAMS`; everything else is `BACKEND_UNAVAILABLE` (retried once).
- Measures decode as `value × 10^unit`. `getmeas` pages with `offset`/`more`.
- Withings asks for at most one poll per 10 minutes per user, so cache TTLs never go below 10 minutes.

## Security

- The client secret and tokens never leave the vault and are never logged or rendered.
- Owner login is password (PBKDF2) + TOTP with lockout. MCP clients get OAuth 2.1 tokens scoped `withings:read`.
- The repo is meant to become public: no secrets, IDs or real health data in code, fixtures or history.
