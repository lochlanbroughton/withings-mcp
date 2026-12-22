import type { CallOutcome, VaultApi, VaultStatus } from "../../src/vault/types.ts";
import { WithingsService } from "../../src/withings/service.ts";
import type { ServerDeps } from "../../src/server/register.ts";
import type { Env } from "../../src/env.ts";

/** In-memory VaultApi for tests. */
export class FakeVault implements VaultApi {
  cache = new Map<string, { value: unknown; storedAt: number; expiresAt: number }>();
  outcomes: CallOutcome[] = [];
  statusOverride: Partial<VaultStatus> = {};
  bearerCalls: boolean[] = [];
  token = "test-token";
  async bearer(force: boolean) {
    this.bearerCalls.push(force);
    return { accessToken: force ? `${this.token}-refreshed` : this.token, expiresAt: Date.now() + 3600_000 };
  }
  async status(): Promise<VaultStatus> {
    return {
      state: "healthy",
      clientConfigured: true,
      clientIdHint: "abc123…",
      connectedAt: 1,
      userId: "1",
      scope: "user.info,user.metrics,user.activity",
      accessExpiresAt: null,
      refreshIssuedAt: null,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastErrorCode: null,
      rateLimitedUntil: null,
      cacheEntries: this.cache.size,
      oldestCacheEntryAt: null,
      ...this.statusOverride,
    };
  }
  async report(o: CallOutcome) {
    this.outcomes.push(o);
  }
  async cacheGet(key: string) {
    const e = this.cache.get(key);
    return e && e.expiresAt > Date.now() ? { value: e.value, storedAt: e.storedAt } : null;
  }
  async cachePut(key: string, value: unknown, ttlMs: number) {
    this.cache.set(key, { value, storedAt: Date.now(), expiresAt: Date.now() + ttlMs });
  }
  async cacheClear() {
    const n = this.cache.size;
    this.cache.clear();
    return n;
  }
  async maintenance() {}
}

export type Route = (params: URLSearchParams, headers: Headers) => unknown | Response | undefined;

/**
 * A fetch that answers Withings `service:action` keys (e.g. "measure:getmeas") from `routes`.
 * Return a body to wrap as `{status: 0, body}`, a Response to send as-is, or undefined to fall through
 * (unmatched → status 2555). Records every call's service, params and auth header.
 */
export function fakeWithings(routes: Record<string, Route>) {
  const calls: Array<{ key: string; params: URLSearchParams; auth: string | null }> = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const params = new URLSearchParams(String(init?.body ?? ""));
    const headers = new Headers(init?.headers);
    const key = `${url.pathname.slice(1)}:${params.get("action")}`;
    calls.push({ key, params, auth: headers.get("Authorization") });
    const route = routes[key];
    const v = route?.(params, headers);
    if (v instanceof Response) return v;
    if (v === undefined) return Response.json({ status: 2555, error: "unknown" });
    return Response.json({ status: 0, body: v });
  }) as typeof fetch;
  return Object.assign(fn, { calls });
}

/** Back-compat name used by tests that never hit Withings. */
export const fakeFetch = (_routes: unknown[] = []) => fakeWithings({});

export function testDeps(fetchFn: typeof fetch, vault = new FakeVault(), env: Partial<Env> = {}): ServerDeps & { vault: FakeVault } {
  return {
    env: { ...env } as Env,
    vault,
    cid: "test",
    makeService: (tool) => new WithingsService(vault, { fetch: fetchFn, cid: "test", tool }),
  };
}
