# withings-mcp

A personal, single-user remote MCP server for your Withings data, running on Cloudflare Workers. It uses the official **Withings Public API** (free plan, OAuth 2.0) and is read-only.

- 7 read-only tools: connection status, devices, goals, body composition (with a smoothed trend weight), raw measurements, daily activity, and an overview.
- 2 prompts and 1 MCP App (weight and body composition trends).
- OAuth 2.1 for MCP clients (`@cloudflare/workers-oauth-provider`) with a password + TOTP owner login. The Withings client secret and tokens are AES-GCM encrypted in a SQLite Durable Object; refresh tokens rotate and are saved before use.

Docs: [deploy](docs/DEPLOY.md) · [plan](docs/PLAN.md) · [tools](docs/TOOLS.md)

```
src/index.ts            Worker entry (handlers + WithingsVault only)
src/worker.ts           OAuthProvider wiring, /mcp handler, /withings/callback, cron
src/server/             McpServer factory, defineTool conventions
src/tools/ prompts/ apps/
src/withings/           API client, service (cache, rate limits), measure types, normalizers
src/vault/              WithingsVault Durable Object (client, tokens, cache), AES-GCM
src/auth/ src/admin/    /authorize (password + TOTP + consent), /admin and the Withings connect flow
```
