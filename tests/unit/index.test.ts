import { describe, expect, it, vi } from "vitest";
import worker from "../../src/index.ts";
import { apiHandler, defaultHandler, providerFor, providerOptions } from "../../src/worker.ts";
import type { Env } from "../../src/env.ts";

const ORIGIN = "https://withings.example.com";
type InReq = Request<unknown, IncomingRequestCfProperties>;
const req = (url: string, init?: RequestInit) => new Request(url, init) as unknown as InReq;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;

class MemoryKV {
  m = new Map<string, string>();
  async get(k: string, type?: string) {
    const v = this.m.get(k);
    return v === undefined ? null : type === "json" ? JSON.parse(v) : v;
  }
  async put(k: string, v: string) {
    this.m.set(k, v);
  }
  async delete(k: string) {
    this.m.delete(k);
  }
  async list() {
    return { keys: [], list_complete: true, cursor: "" };
  }
}

const env = (over: Partial<Env> = {}) => ({ OAUTH_KV: new MemoryKV(), ...over }) as unknown as Env;

describe("worker entry", () => {
  it("configures the OAuth provider as documented", () => {
    const o = providerOptions(ORIGIN);
    expect(o).toMatchObject({
      apiRoute: "/mcp",
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      scopesSupported: ["withings:read"],
      accessTokenTTL: 3600,
      refreshTokenIdleTTL: 30 * 86400,
      clientIdMetadataDocumentEnabled: true,
      resourceMetadata: { resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] },
    });
    expect(providerFor(ORIGIN)).toBe(providerFor(ORIGIN));
  });

  it("GET /healthz returns ok and the version only", async () => {
    const res = await defaultHandler.fetch(req(`${ORIGIN}/healthz`), env(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(Object.keys(body).sort()).toEqual(["name", "ok", "version"]);
  });

  it("unknown paths are 404", async () => {
    expect((await defaultHandler.fetch(req(`${ORIGIN}/nope`), env(), ctx)).status).toBe(404);
    expect((await defaultHandler.fetch(req(`${ORIGIN}/administrator`), env(), ctx)).status).toBe(404);
  });

  it("serves protected resource metadata and challenges unauthenticated /mcp", async () => {
    const e = env();
    // workerd exposes compatibility flags here; wrangler.jsonc enables global_fetch_strictly_public (needed for CIMD).
    vi.stubGlobal("Cloudflare", { compatibilityFlags: { global_fetch_strictly_public: true } });
    const prm = await worker.fetch(req(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`), e, ctx);
    expect(prm.status).toBe(200);
    const meta = (await prm.json()) as Record<string, unknown>;
    expect(meta.resource).toBe(`${ORIGIN}/mcp`);
    expect(meta.scopes_supported).toEqual(["withings:read"]);

    const as = await worker.fetch(req(`${ORIGIN}/.well-known/oauth-authorization-server`), e, ctx);
    const asMeta = (await as.json()) as Record<string, unknown>;
    expect(asMeta.authorization_endpoint).toBe(`${ORIGIN}/authorize`);
    expect(asMeta.token_endpoint).toBe(`${ORIGIN}/token`);
    expect(asMeta.registration_endpoint).toBe(`${ORIGIN}/register`);
    expect(asMeta.client_id_metadata_document_supported).toBe(true);

    const mcp = await worker.fetch(req(`${ORIGIN}/mcp`, { method: "POST", body: "{}" }), e, ctx);
    expect(mcp.status).toBe(401);
    expect(mcp.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
    vi.unstubAllGlobals();
  });

  it("the MCP handler is rate limited", async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const res = await apiHandler.fetch(req(`${ORIGIN}/mcp`, { method: "POST", body: "{}" }), env({ MCP_RATE_LIMITER: { limit } } as never), ctx);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(limit).toHaveBeenCalled();
  });
});
