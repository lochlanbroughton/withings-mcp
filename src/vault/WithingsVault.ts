import { DurableObject } from "cloudflare:workers";
import {
  authorizeUrl,
  exchangeCode,
  refreshTokens,
  WithingsError,
  type BearerToken,
  type ClientCredentials,
  type OAuthTokens,
  type WithingsErrorCode,
} from "../withings/client.ts";
import type { Env } from "../env.ts";
import { bytesToB64url, decryptString, encryptString, importVaultKey, randomBytes, timingSafeEqualStr, type Sealed } from "./crypto.ts";
import type { CallOutcome, HealthState, VaultAdminApi, VaultApi, VaultStatus } from "./types.ts";

const MIN = 60_000;
const DAY = 86_400_000;
/** Refresh the access token (3 h) when it has less than this left. */
export const TOKEN_SKEW_MS = 10 * MIN;
/** Cron rotates the refresh token once it is this old (it lives a year; rotating early keeps it alive). */
export const REFRESH_ROTATE_AFTER_MS = 30 * DAY;
export const CONNECT_STATE_TTL_MS = 10 * MIN;
export const BACKOFF_START_MS = 15 * MIN;
export const BACKOFF_MAX_MS = 6 * 60 * MIN;
export const FAILURE_WINDOW_MS = 10 * MIN;
export const DEGRADED_AFTER_FAILURES = 3;
/** DO SQLite rows max out at 2 MB; leave headroom. */
export const MAX_CACHE_VALUE_CHARS = 1_500_000;

/** Extra RPC surface used by /authorize and /admin (login lockout, TOTP replay protection). */
export interface VaultAuthApi {
  lockoutCheck(bucket: string, limit: number, windowMs: number): Promise<number>;
  lockoutFail(bucket: string, limit: number, windowMs: number): Promise<number>;
  lockoutClear(bucket: string): Promise<void>;
  consumeTotpStep(step: number): Promise<boolean>;
}

export type VaultStub = VaultApi & VaultAdminApi & VaultAuthApi;

/** The single vault instance. RPC return types are plain data, so the cast is sound. */
export function vaultFor(env: Env): VaultStub {
  return env.WITHINGS_VAULT.get(env.WITHINGS_VAULT.idFromName("withings")) as unknown as VaultStub;
}

// ---------- pure health logic (unit-tested) ----------

export interface HealthRow {
  state: HealthState;
  last_success_at: number | null;
  last_error_at: number | null;
  last_error_code: string | null;
  rate_limited_until: number | null;
  backoff_ms: number;
  failures: number[];
}

export const initialHealth = (): HealthRow => ({
  state: "healthy",
  last_success_at: null,
  last_error_at: null,
  last_error_code: null,
  rate_limited_until: null,
  backoff_ms: 0,
  failures: [],
});

/** Applies an upstream call outcome to the stored health. */
export function applyOutcome(h: HealthRow, o: CallOutcome, now: number): HealthRow {
  const next: HealthRow = { ...h, failures: h.failures.filter((t) => now - t < FAILURE_WINDOW_MS) };
  if (o.ok) {
    next.last_success_at = now;
    next.backoff_ms = 0;
    next.failures = [];
    if (next.rate_limited_until !== null && next.rate_limited_until <= now) next.rate_limited_until = null;
    next.state = "healthy";
    return next;
  }
  const code = o.code ?? "BACKEND_UNAVAILABLE";
  switch (code) {
    case "RATE_LIMITED": {
      let waitMs: number;
      if (o.retryAfterSec && o.retryAfterSec > 0) waitMs = o.retryAfterSec * 1000;
      else {
        waitMs = h.backoff_ms > 0 ? Math.min(h.backoff_ms * 2, BACKOFF_MAX_MS) : BACKOFF_START_MS;
        next.backoff_ms = waitMs;
      }
      next.rate_limited_until = Math.max(now + waitMs, h.rate_limited_until ?? 0);
      break;
    }
    case "BACKEND_UNAVAILABLE":
      next.failures = [...next.failures, now].slice(-20);
      if (next.failures.length >= DEGRADED_AFTER_FAILURES && next.state === "healthy") next.state = "degraded";
      break;
    case "REAUTH_REQUIRED":
      next.state = "reauth_required";
      break;
    default:
      return h;
  }
  next.last_error_at = now;
  next.last_error_code = code;
  return next;
}

/** The state shown to callers. */
export function effectiveState(stored: HealthState, hasClient: boolean, hasTokens: boolean): HealthState {
  if (!hasClient) return "unconfigured";
  if (!hasTokens) return stored === "reauth_required" ? "reauth_required" : "not_connected";
  if (stored === "unconfigured" || stored === "not_connected") return "healthy";
  return stored;
}

export function lockoutRemaining(failures: number[], limit: number, windowMs: number, now: number): number {
  const recent = failures.filter((t) => now - t < windowMs).sort((a, b) => a - b);
  if (recent.length < limit) return 0;
  const pivot = recent[recent.length - limit]!;
  return Math.max(0, pivot + windowMs - now);
}

/** Errors thrown over Workers RPC lose their class: the code prefixes the message. */
function vaultError(code: WithingsErrorCode, message: string, details: WithingsError["details"] = {}) {
  return new WithingsError(code, `${code}: ${message}`, details);
}

const MAX_CLIENT_FIELD = 512;

// ---------- the Durable Object ----------

type Row = Record<string, SqlStorageValue>;

interface TokenRow {
  access: Sealed;
  refresh: Sealed;
  expiresAt: number;
  refreshIssuedAt: number;
  connectedAt: number;
  userId: string;
  scope: string;
}

export class WithingsVault extends DurableObject<Env> implements VaultApi, VaultAdminApi, VaultAuthApi {
  readonly #sql: SqlStorage;
  #inflight?: Promise<BearerToken>;
  #token?: BearerToken;
  #cryptoKey?: Promise<CryptoKey>;
  /** Bumped by connect/disconnect/wipe so an in-flight refresh can't persist over newer tokens. */
  #generation = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    void ctx.blockConcurrencyWhile(async () => this.#migrate());
  }

  #migrate() {
    const stmts = [
      `CREATE TABLE IF NOT EXISTS client (id INTEGER PRIMARY KEY CHECK (id = 1), client_id TEXT NOT NULL, ciphertext TEXT NOT NULL,
        iv TEXT NOT NULL, key_version INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS tokens (id INTEGER PRIMARY KEY CHECK (id = 1),
        access_ct TEXT NOT NULL, access_iv TEXT NOT NULL, refresh_ct TEXT NOT NULL, refresh_iv TEXT NOT NULL, key_version INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, refresh_issued_at INTEGER NOT NULL, connected_at INTEGER NOT NULL, user_id TEXT NOT NULL, scope TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS connect_state (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS health (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL, last_success_at INTEGER,
        last_error_at INTEGER, last_error_code TEXT, rate_limited_until INTEGER, backoff_ms INTEGER NOT NULL DEFAULT 0,
        failures TEXT NOT NULL DEFAULT '[]', last_totp_step INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, stored_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS cache_expires ON cache (expires_at)`,
      `CREATE TABLE IF NOT EXISTS lockout (bucket TEXT PRIMARY KEY, failures TEXT NOT NULL)`,
    ];
    for (const s of stmts) this.#sql.exec(s);
    this.#sql.exec(`INSERT OR IGNORE INTO health (id, state) VALUES (1, 'healthy')`);
  }

  /** Overridable in tests to inject a fake fetch. */
  protected fetcher(): typeof fetch {
    return fetch;
  }

  #rows<T extends Row>(q: string, ...b: unknown[]): T[] {
    return this.#sql.exec<T>(q, ...b).toArray();
  }

  #key(): Promise<CryptoKey> {
    this.#cryptoKey ??= importVaultKey(this.env.VAULT_ENC_KEY).catch((e) => {
      this.#cryptoKey = undefined;
      throw e;
    });
    return this.#cryptoKey;
  }

  #health(): HealthRow & { last_totp_step: number } {
    const r = this.#rows<Row>(`SELECT * FROM health WHERE id = 1`)[0];
    if (!r) return { ...initialHealth(), last_totp_step: 0 };
    return {
      state: r.state as HealthState,
      last_success_at: (r.last_success_at as number | null) ?? null,
      last_error_at: (r.last_error_at as number | null) ?? null,
      last_error_code: (r.last_error_code as string | null) ?? null,
      rate_limited_until: (r.rate_limited_until as number | null) ?? null,
      backoff_ms: Number(r.backoff_ms ?? 0),
      failures: parseTimes(r.failures),
      last_totp_step: Number(r.last_totp_step ?? 0),
    };
  }

  #saveHealth(h: HealthRow) {
    this.#sql.exec(
      `UPDATE health SET state = ?, last_success_at = ?, last_error_at = ?, last_error_code = ?, rate_limited_until = ?,
        backoff_ms = ?, failures = ? WHERE id = 1`,
      h.state,
      h.last_success_at,
      h.last_error_at,
      h.last_error_code,
      h.rate_limited_until,
      h.backoff_ms,
      JSON.stringify(h.failures),
    );
  }

  #clientRow(): { clientId: string; secret: Sealed; updatedAt: number } | null {
    const r = this.#rows<Row>(`SELECT * FROM client WHERE id = 1`)[0];
    if (!r) return null;
    return {
      clientId: String(r.client_id),
      secret: { ciphertext: String(r.ciphertext), iv: String(r.iv), keyVersion: Number(r.key_version) },
      updatedAt: Number(r.updated_at),
    };
  }

  async #client(): Promise<ClientCredentials> {
    const c = this.#clientRow();
    if (!c) throw vaultError("NOT_CONNECTED", "No Withings app (client ID and secret) is configured. Add it at /admin.");
    return { clientId: c.clientId, clientSecret: await decryptString(await this.#key(), c.secret, "client_secret") };
  }

  #tokenRow(): TokenRow | null {
    const r = this.#rows<Row>(`SELECT * FROM tokens WHERE id = 1`)[0];
    if (!r) return null;
    const kv = Number(r.key_version);
    return {
      access: { ciphertext: String(r.access_ct), iv: String(r.access_iv), keyVersion: kv },
      refresh: { ciphertext: String(r.refresh_ct), iv: String(r.refresh_iv), keyVersion: kv },
      expiresAt: Number(r.expires_at),
      refreshIssuedAt: Number(r.refresh_issued_at),
      connectedAt: Number(r.connected_at),
      userId: String(r.user_id),
      scope: String(r.scope),
    };
  }

  /** Persists a token pair. Called before any new access token is handed out, so a rotated refresh token is never lost. */
  async #storeTokens(t: OAuthTokens, connectedAt: number) {
    const key = await this.#key();
    const [access, refresh] = await Promise.all([encryptString(key, t.accessToken, "access_token"), encryptString(key, t.refreshToken, "refresh_token")]);
    this.#sql.exec(
      `INSERT OR REPLACE INTO tokens (id, access_ct, access_iv, refresh_ct, refresh_iv, key_version, expires_at, refresh_issued_at, connected_at, user_id, scope)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      access.ciphertext,
      access.iv,
      refresh.ciphertext,
      refresh.iv,
      access.keyVersion,
      t.expiresAt,
      Date.now(),
      connectedAt,
      t.userId,
      t.scope,
    );
    this.#token = { accessToken: t.accessToken, expiresAt: t.expiresAt };
  }

  #dropTokens() {
    this.#generation++;
    this.#token = undefined;
    this.#inflight = undefined;
    this.#sql.exec(`DELETE FROM tokens`);
  }

  // ----- VaultApi -----

  async bearer(force: boolean): Promise<BearerToken> {
    const now = Date.now();
    if (!this.#clientRow()) throw vaultError("NOT_CONNECTED", "No Withings app (client ID and secret) is configured. Add it at /admin.");
    const health = this.#health();
    const row = this.#tokenRow();
    if (!row) {
      if (health.state === "reauth_required") throw vaultError("REAUTH_REQUIRED", "Withings access was revoked or expired. Connect Withings again at /admin.");
      throw vaultError("NOT_CONNECTED", "Withings is not connected yet. Connect it at /admin.");
    }
    if (health.state === "reauth_required") throw vaultError("REAUTH_REQUIRED", "Withings refused the stored refresh token. Connect Withings again at /admin.");
    if (health.rate_limited_until && health.rate_limited_until > now)
      throw vaultError("RATE_LIMITED", "Withings rate limit in effect", { retryAfterSec: Math.ceil((health.rate_limited_until - now) / 1000) });

    if (!force) {
      const cur = this.#token ?? (await this.#loadAccess(row));
      if (cur && cur.expiresAt - now > TOKEN_SKEW_MS) return cur;
    }
    this.#inflight ??= this.#refresh().finally(() => (this.#inflight = undefined));
    return this.#inflight;
  }

  async #loadAccess(row: TokenRow): Promise<BearerToken | undefined> {
    try {
      const accessToken = await decryptString(await this.#key(), row.access, "access_token");
      this.#token = { accessToken, expiresAt: row.expiresAt };
      return this.#token;
    } catch {
      return undefined;
    }
  }

  async #refresh(): Promise<BearerToken> {
    const gen = this.#generation;
    const row = this.#tokenRow();
    if (!row) throw vaultError("NOT_CONNECTED", "Withings is not connected yet. Connect it at /admin.");
    const creds = await this.#client();
    const refreshToken = await decryptString(await this.#key(), row.refresh, "refresh_token");
    let t: OAuthTokens;
    try {
      t = await refreshTokens(this.fetcher(), creds, refreshToken);
    } catch (e) {
      const err = e instanceof WithingsError ? e : new WithingsError("BACKEND_UNAVAILABLE", "Token refresh failed");
      if (gen === this.#generation) {
        this.#saveHealth(applyOutcome(this.#health(), { ok: false, code: err.code, status: err.details.status, retryAfterSec: err.details.retryAfterSec }, Date.now()));
        // Tokens stay stored: the admin "Test connection" button retries them before a full reconnect.
        if (err.code === "REAUTH_REQUIRED") this.#token = undefined;
      }
      throw vaultError(err.code, err.message.startsWith(err.code) ? err.message.slice(err.code.length + 2) : err.message, err.details);
    }
    if (gen !== this.#generation) return { accessToken: t.accessToken, expiresAt: t.expiresAt };
    // Save the rotated refresh token first: the old one stops working 8 h from now.
    await this.#storeTokens({ ...t, userId: t.userId || row.userId, scope: t.scope || row.scope }, row.connectedAt);
    return { accessToken: t.accessToken, expiresAt: t.expiresAt };
  }

  async status(): Promise<VaultStatus> {
    const now = Date.now();
    const client = this.#clientRow();
    const tokens = this.#tokenRow();
    const h = this.#health();
    const cache = this.#rows<Row>(`SELECT COUNT(*) AS n, MIN(stored_at) AS oldest FROM cache WHERE expires_at > ?`, now)[0];
    return {
      state: effectiveState(h.state, !!client, !!tokens),
      clientConfigured: !!client,
      clientIdHint: client ? `${client.clientId.slice(0, 6)}…` : null,
      connectedAt: tokens?.connectedAt ?? null,
      userId: tokens?.userId || null,
      scope: tokens?.scope || null,
      accessExpiresAt: tokens?.expiresAt ?? null,
      refreshIssuedAt: tokens?.refreshIssuedAt ?? null,
      lastSuccessAt: h.last_success_at,
      lastErrorAt: h.last_error_at,
      lastErrorCode: h.last_error_code,
      rateLimitedUntil: h.rate_limited_until !== null && h.rate_limited_until > now ? h.rate_limited_until : null,
      cacheEntries: Number(cache?.n ?? 0),
      oldestCacheEntryAt: (cache?.oldest as number | null) ?? null,
    };
  }

  async report(outcome: CallOutcome): Promise<void> {
    this.#saveHealth(applyOutcome(this.#health(), outcome, Date.now()));
  }

  async cacheGet(key: string): Promise<{ value: unknown; storedAt: number } | null> {
    const r = this.#rows<Row>(`SELECT value, stored_at FROM cache WHERE key = ? AND expires_at > ?`, key, Date.now())[0];
    if (!r) return null;
    try {
      return { value: JSON.parse(String(r.value)), storedAt: Number(r.stored_at) };
    } catch {
      this.#sql.exec(`DELETE FROM cache WHERE key = ?`, key);
      return null;
    }
  }

  async cachePut(key: string, value: unknown, ttlMs: number): Promise<void> {
    if (!(ttlMs > 0) || value === undefined) return;
    const json = JSON.stringify(value);
    if (json === undefined || json.length > MAX_CACHE_VALUE_CHARS) return;
    const now = Date.now();
    this.#sql.exec(`INSERT OR REPLACE INTO cache (key, value, stored_at, expires_at) VALUES (?, ?, ?, ?)`, key, json, now, now + ttlMs);
  }

  async cacheClear(): Promise<number> {
    const n = Number(this.#rows<Row>(`SELECT COUNT(*) AS n FROM cache`)[0]?.n ?? 0);
    this.#sql.exec(`DELETE FROM cache`);
    return n;
  }

  async maintenance(): Promise<void> {
    const now = Date.now();
    this.#sql.exec(`DELETE FROM cache WHERE expires_at <= ?`, now);
    this.#sql.exec(`DELETE FROM connect_state WHERE expires_at <= ?`, now);
    const h = this.#health();
    const next: HealthRow = { ...h, failures: h.failures.filter((t) => now - t < FAILURE_WINDOW_MS) };
    if (next.rate_limited_until !== null && next.rate_limited_until <= now) next.rate_limited_until = null;
    if (next.state === "degraded" && next.failures.length < DEGRADED_AFTER_FAILURES) next.state = "healthy";
    this.#saveHealth(next);
    for (const r of this.#rows<Row>(`SELECT bucket, failures FROM lockout`)) {
      if (!parseTimes(r.failures).some((t) => now - t < DAY)) this.#sql.exec(`DELETE FROM lockout WHERE bucket = ?`, r.bucket);
    }
    // Keep the year-long refresh token young, so an unused server never drifts into a forced reconnect.
    const row = this.#tokenRow();
    if (row && next.state !== "reauth_required" && now - row.refreshIssuedAt > REFRESH_ROTATE_AFTER_MS) {
      try {
        await this.bearer(true);
      } catch {
        /* health already records the failure */
      }
    }
  }

  // ----- VaultAdminApi -----

  async setClient(clientId: string, clientSecret: string): Promise<void> {
    const id = typeof clientId === "string" ? clientId.trim() : "";
    const secret = typeof clientSecret === "string" ? clientSecret.trim() : "";
    const ok = (v: string) => v.length > 0 && v.length <= MAX_CLIENT_FIELD && !/\s/.test(v);
    if (!ok(id) || !ok(secret)) throw new Error("Invalid client ID or secret format");
    const sealed = await encryptString(await this.#key(), secret, "client_secret");
    this.#sql.exec(
      `INSERT OR REPLACE INTO client (id, client_id, ciphertext, iv, key_version, updated_at) VALUES (1, ?, ?, ?, ?, ?)`,
      id,
      sealed.ciphertext,
      sealed.iv,
      sealed.keyVersion,
      Date.now(),
    );
    // Tokens belong to the old app: they must be re-issued for the new one.
    this.#dropTokens();
    this.#sql.exec(`DELETE FROM cache`);
    this.#saveHealth(initialHealth());
  }

  async beginConnect(redirectUri: string): Promise<{ url: string; state: string }> {
    const c = this.#clientRow();
    if (!c) throw vaultError("NOT_CONNECTED", "Save the Withings client ID and secret first.");
    const state = bytesToB64url(randomBytes(24));
    this.#sql.exec(`INSERT OR REPLACE INTO connect_state (id, state, expires_at) VALUES (1, ?, ?)`, state, Date.now() + CONNECT_STATE_TTL_MS);
    return { url: authorizeUrl(c.clientId, redirectUri, state), state };
  }

  async completeConnect(state: string, code: string, redirectUri: string): Promise<void> {
    const r = this.#rows<Row>(`SELECT state, expires_at FROM connect_state WHERE id = 1`)[0];
    this.#sql.exec(`DELETE FROM connect_state`); // single use, whatever happens next
    if (!r || Number(r.expires_at) <= Date.now() || typeof state !== "string" || !timingSafeEqualStr(String(r.state), state))
      throw vaultError("BAD_PARAMS", "The connect request expired or doesn't match. Start again from /admin.");
    if (typeof code !== "string" || !code || code.length > 512) throw vaultError("BAD_PARAMS", "Withings sent no authorization code.");
    const creds = await this.#client();
    let t: OAuthTokens;
    try {
      t = await exchangeCode(this.fetcher(), creds, code, redirectUri);
    } catch (e) {
      const err = e instanceof WithingsError ? e : new WithingsError("BACKEND_UNAVAILABLE", "Code exchange failed");
      throw vaultError(err.code, err.message, err.details);
    }
    this.#dropTokens();
    await this.#storeTokens(t, Date.now());
    this.#sql.exec(`DELETE FROM cache`);
    this.#saveHealth({ ...initialHealth(), last_success_at: Date.now() });
  }

  async testConnection(): Promise<void> {
    const h = this.#health();
    if (h.state === "reauth_required") this.#saveHealth({ ...h, state: "healthy" });
    await this.bearer(true);
  }

  async disconnect(): Promise<void> {
    this.#dropTokens();
    this.#sql.exec(`DELETE FROM cache`);
    this.#sql.exec(`DELETE FROM connect_state`);
    this.#saveHealth(initialHealth());
  }

  async wipe(): Promise<void> {
    await this.disconnect();
    this.#sql.exec(`DELETE FROM client`);
  }

  // ----- VaultAuthApi -----

  #lockoutTimes(bucket: string): number[] {
    return parseTimes(this.#rows<Row>(`SELECT failures FROM lockout WHERE bucket = ?`, bucket)[0]?.failures);
  }

  async lockoutCheck(bucket: string, limit: number, windowMs: number): Promise<number> {
    return lockoutRemaining(this.#lockoutTimes(bucket), limit, windowMs, Date.now());
  }

  async lockoutFail(bucket: string, limit: number, windowMs: number): Promise<number> {
    const now = Date.now();
    const times = [...this.#lockoutTimes(bucket).filter((t) => now - t < windowMs), now].slice(-100);
    this.#sql.exec(`INSERT OR REPLACE INTO lockout (bucket, failures) VALUES (?, ?)`, bucket, JSON.stringify(times));
    return lockoutRemaining(times, limit, windowMs, now);
  }

  async lockoutClear(bucket: string): Promise<void> {
    this.#sql.exec(`DELETE FROM lockout WHERE bucket = ?`, bucket);
  }

  async consumeTotpStep(step: number): Promise<boolean> {
    if (!Number.isInteger(step) || step <= 0) return false;
    if (step <= this.#health().last_totp_step) return false;
    this.#sql.exec(`UPDATE health SET last_totp_step = ? WHERE id = 1`, step);
    return true;
  }
}

function parseTimes(v: unknown): number[] {
  try {
    const a = JSON.parse(String(v ?? "[]"));
    return Array.isArray(a) ? a.filter((x): x is number => typeof x === "number") : [];
  } catch {
    return [];
  }
}
