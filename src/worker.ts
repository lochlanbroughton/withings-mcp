/**
 * Worker entry: OAuthProvider wraps everything.
 * - `/mcp` (apiHandler): bearer-token protected, rate limited, a fresh stateless McpServer per request.
 * - defaultHandler: `/healthz`, `/authorize` (owner login + consent), `/admin/*`, `/withings/callback`.
 * - `scheduled`: vault maintenance (refresh-token upkeep, cache GC) and OAuth KV purge.
 *
 * `resourceMetadata.resource` must be an absolute URL fixed at construction, so the provider is built
 * lazily per origin (`${origin}/mcp`) — the documented pattern for a Worker served on several hostnames
 * (workers.dev, a custom domain, localhost under `wrangler dev`). Set PUBLIC_URL to pin one origin.
 */
import { OAuthProvider, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import type { Env } from "./env.ts";
import { handleAdmin } from "./admin/routes.ts";
import { handleAuthorize } from "./auth/authorize.ts";
import { WithingsService } from "./withings/service.ts";
import { handleWithingsCallback } from "./admin/connect.ts";
import { buildServer, SERVER_INFO } from "./server/factory.ts";
import type { ServerDeps } from "./server/register.ts";
import { log } from "./lib/log.ts";
import { originOf } from "./lib/origin.ts";
import { vaultFor } from "./vault/WithingsVault.ts";

// The Worker entry is src/index.ts; it may only export handlers and Durable Object classes.

export const ACCESS_TOKEN_TTL_SEC = 3600;
export const REFRESH_TOKEN_IDLE_TTL_SEC = 30 * 86_400;
export const SCOPES = ["withings:read"];

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });

export const apiHandler: ExportedHandler<Env> & Required<Pick<ExportedHandler<Env>, "fetch">> = {
  async fetch(request, env, ctx) {
    const props = (ctx as ExecutionContext & { props?: { userId?: string } }).props;
    if (env.MCP_RATE_LIMITER) {
      const key = props?.userId ?? request.headers.get("CF-Connecting-IP") ?? "unknown";
      const { success } = await env.MCP_RATE_LIMITER.limit({ key });
      if (!success)
        return json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Rate limit exceeded; retry in 60 s" } }, 429, { "Retry-After": "60" });
    }
    const vault = vaultFor(env);
    const cid = crypto.randomUUID().slice(0, 8);
    const deps: ServerDeps = {
      env,
      vault,
      cid,
      makeService: (tool) => new WithingsService(vault, { cid, tool }),
    };
    const extra = (env.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const handler = createMcpHandler(() => buildServer(deps), {
      route: "/mcp",
      allowedOriginHostnames: [new URL(request.url).hostname, "localhost", "127.0.0.1", ...extra],
      authContext: { props: { ...(props ?? {}) } },
    });
    return handler(request, env, ctx);
  },
};

export const defaultHandler: ExportedHandler<Env> & Required<Pick<ExportedHandler<Env>, "fetch">> = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz" && (request.method === "GET" || request.method === "HEAD"))
      return json({ ok: true, name: SERVER_INFO.name, version: SERVER_INFO.version });
    if (pathname === "/authorize") return handleAuthorize(request, env);
    if (pathname === "/withings/callback") return handleWithingsCallback(request, env);
    if (pathname === "/admin" || pathname.startsWith("/admin/")) return handleAdmin(request, env);
    return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  },
};

export function providerOptions(origin: string): OAuthProviderOptions<Env> {
  return {
    apiRoute: "/mcp",
    apiHandler,
    defaultHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    scopesSupported: SCOPES,
    requiredScopes: SCOPES,
    accessTokenTTL: ACCESS_TOKEN_TTL_SEC,
    refreshTokenTTL: REFRESH_TOKEN_IDLE_TTL_SEC,
    refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL_SEC,
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      resource_name: "Withings MCP",
    },
  };
}

const providers = new Map<string, OAuthProvider<Env>>();

export function providerFor(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (!p) {
    if (providers.size >= 8) providers.clear();
    p = new OAuthProvider<Env>(providerOptions(origin));
    providers.set(origin, p);
  }
  return p;
}


export const worker = {
  fetch(request, env, ctx) {
    return providerFor(originOf(request, env)).fetch(request, env, ctx);
  },
  async scheduled(_controller, env, ctx) {
    const provider = providerFor(env.PUBLIC_URL ? new URL(env.PUBLIC_URL!).origin : "https://withings-mcp.invalid");
    const purge = async () => {
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        const r = await provider.purgeExpiredData(env, cursor ? { cursor } : {});
        if (r.done || !r.cursor) return;
        cursor = r.cursor;
      }
    };
    const results = await Promise.allSettled([vaultFor(env).maintenance(), purge()]);
    for (const r of results)
      if (r.status === "rejected") log({ event: "cron.error", code: r.reason instanceof Error ? r.reason.name : "unknown" });
    void ctx;
  },
} satisfies ExportedHandler<Env>;
