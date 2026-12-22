# Deploying the Withings MCP server

A single-user Worker on your own Cloudflare account. Allow about 20 minutes.

## 1. Prerequisites

- A Cloudflare account and `npx wrangler login`. The Free plan is enough.
- A Withings account with data, and an authenticator app for TOTP.
- Accounts created after 12 Oct 2026 need Withings+ for free-plan developer apps to read third-party data; older accounts don't.

## 2. Create resources

```bash
npm ci
npm run build:apps                           # MCP Apps bundle → apps/dist (npm run deploy does this too)
```

The `OAUTH_KV` namespace has no id in `wrangler.jsonc`. The first `wrangler deploy` creates it, and later deploys reuse the namespace already bound to the Worker.

For a custom domain, add a `routes` entry to `wrangler.jsonc` and set the `PUBLIC_URL` var to that origin. Without it, OAuth metadata and the Withings callback use the request's origin.

## 3. Secrets

```bash
npm run setup:secrets -- --put
```

This asks for an owner password, then generates and uploads `OWNER_PASSWORD_HASH`, `OWNER_TOTP_SECRET`, `VAULT_ENC_KEY` and `COOKIE_SIGNING_KEY`. It prints an `otpauth://` URI to add to your authenticator app. Use `--dev-vars` instead to write a local `.dev.vars`.

## 4. Deploy

```bash
npm run deploy
```

## 5. Create the Withings developer app

In the [Withings developer dashboard](https://developer.withings.com/dashboard/), create a Public API application:

- Callback URL: `https://<your-worker>/withings/callback` (the `/admin` page shows the exact value).
- Note the client ID and client secret. Don't paste them anywhere except `/admin`.

## 6. Connect

1. Open `https://<your-worker>/admin` and sign in with password + TOTP.
2. Enter the client ID and secret. The secret is stored AES-GCM encrypted in the `WithingsVault` Durable Object and never shown again.
3. Click **Connect Withings**, sign in to Withings and allow access (scopes `user.info,user.metrics,user.activity`).
4. **Test connection** refreshes the token and checks the API.

## 7. Connect clients

The MCP URL is `https://<your-worker>/mcp`.

- **claude.ai / Claude Desktop:** Settings → Connectors → Add custom connector → paste the URL, then sign in with password + TOTP and approve.
- **Claude Code:** `claude mcp add --transport http withings https://<your-worker>/mcp`, then `/mcp` to authenticate.

## Operations

- **Health:** `withings_connection_status` and `/admin` show the state. `/healthz` is a public liveness check.
- **Tokens:** access tokens last 3 hours and are refreshed on demand. Refresh tokens last a year and rotate on every refresh; the vault saves the new one before using it. The daily cron also rotates a refresh token older than 30 days, so an idle server stays connected.
- **Reauth:** if Withings rejects the refresh token, the state becomes `reauth_required`. Click **Reconnect** in `/admin`.
- **Changing the client:** saving a new client ID/secret drops the stored tokens and cache; connect again.
- **Rate limits:** on status 601 the server backs off and serves cached data.
- **Cron** (`0 6 * * *`): refresh-token rotation, cache GC and OAuth token purge.
- **Logs:** only correlation id, tool, endpoint, status, latency and cache hit. Never bodies, tokens or health values.
- **Disconnect / wipe:** `/admin` can drop the Withings tokens, or wipe the client, tokens and cache.

## Local development

```bash
npm run setup:secrets -- --dev-vars   # writes .dev.vars
npm run dev                           # callback is http://localhost:8787/withings/callback
npm test                              # unit tests, no network
```
