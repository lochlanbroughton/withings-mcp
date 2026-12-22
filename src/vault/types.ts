import type { BearerToken } from "../withings/client.ts";

/**
 * unconfigured: no Withings client ID/secret saved. not_connected: client saved, owner hasn't connected
 * their Withings account. reauth_required: Withings refused the refresh token (connect again).
 */
export type HealthState = "unconfigured" | "not_connected" | "healthy" | "degraded" | "reauth_required";

export interface VaultStatus {
  state: HealthState;
  clientConfigured: boolean;
  /** Public part of the client ID (first 6 chars) so the owner can recognise it. */
  clientIdHint: string | null;
  /** Epoch ms the account was connected (latest code exchange). */
  connectedAt: number | null;
  /** Withings user id of the connected account. */
  userId: string | null;
  scope: string | null;
  /** Epoch ms the current access token expires. */
  accessExpiresAt: number | null;
  /** Epoch ms the current refresh token was issued (it is valid for a year). */
  refreshIssuedAt: number | null;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastErrorCode: string | null;
  /** Epoch ms before which no Withings call may be made. */
  rateLimitedUntil: number | null;
  cacheEntries: number;
  oldestCacheEntryAt: number | null;
}

/** Outcome of an upstream call, reported back to the vault for health tracking. */
export interface CallOutcome {
  ok: boolean;
  code?: string;
  status?: number;
  retryAfterSec?: number;
}

/**
 * RPC surface of the WithingsVault Durable Object (one instance, `idFromName("withings")`).
 * Everything the MCP side needs goes through this interface so tools can be tested with a fake.
 */
export interface VaultApi {
  /** Access token; refreshes (single-flight, rotated refresh token saved first) when near expiry or `force`. */
  bearer(force: boolean): Promise<BearerToken>;
  status(): Promise<VaultStatus>;
  report(outcome: CallOutcome): Promise<void>;
  cacheGet(key: string): Promise<{ value: unknown; storedAt: number } | null>;
  cachePut(key: string, value: unknown, ttlMs: number): Promise<void>;
  cacheClear(): Promise<number>;
  /** Cron: refresh-token upkeep, cache GC. */
  maintenance(): Promise<void>;
}

/** Admin-only surface: client credentials and the Withings connect flow. */
export interface VaultAdminApi {
  setClient(clientId: string, clientSecret: string): Promise<void>;
  /** Starts a connect: returns Withings' authorize URL and the single-use state (10 min). */
  beginConnect(redirectUri: string): Promise<{ url: string; state: string }>;
  /** Finishes a connect: consumes `state`, exchanges `code` (valid 30 s) and stores the tokens. */
  completeConnect(state: string, code: string, redirectUri: string): Promise<void>;
  /** Forces a token refresh (also after reauth_required), proving the stored refresh token still works. */
  testConnection(): Promise<void>;
  /** Deletes the tokens and cached data, keeps the client credentials. */
  disconnect(): Promise<void>;
  /** Deletes everything Withings-related: client, tokens, cache. */
  wipe(): Promise<void>;
}
