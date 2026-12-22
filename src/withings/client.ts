/**
 * Low-level Withings Public API client.
 * - Every call is a form-encoded POST to https://wbsapi.withings.net/<service> with an `action`.
 * - Responses are HTTP 200 with `{ status, body }`; `status` != 0 is an error (see mapStatus).
 * - OAuth 2.0: the authorization code lives 30 s, access tokens 3 h, refresh tokens 1 year and they rotate
 *   (the previous refresh token dies 8 h after a new one is issued). The vault owns token storage.
 */

export const API_BASE = "https://wbsapi.withings.net";
export const AUTHORIZE_URL = "https://account.withings.com/oauth2_user/authorize2";
/** Scopes this server asks for. `user.metrics`: getmeas; `user.activity`: activity, sleep; `user.info`: devices, goals. */
export const WITHINGS_SCOPES = ["user.info", "user.metrics", "user.activity"] as const;

export type WithingsErrorCode =
  | "NOT_CONNECTED"
  | "REAUTH_REQUIRED"
  | "RATE_LIMITED"
  | "NOT_FOUND"
  | "BACKEND_UNAVAILABLE"
  | "BAD_PARAMS"
  | "SCHEMA_MISMATCH";

export interface WithingsErrorDetails {
  /** Withings body `status` code, when there was one. */
  status?: number;
  httpStatus?: number;
  retryAfterSec?: number;
  endpoint?: string;
}

export class WithingsError extends Error {
  constructor(
    readonly code: WithingsErrorCode,
    message: string,
    readonly details: WithingsErrorDetails = {},
  ) {
    super(message);
    this.name = "WithingsError";
  }
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
  userId: string;
  scope: string;
}

export interface BearerToken {
  accessToken: string;
  expiresAt: number;
}

/** Internal: an access token Withings refused (refresh once, then REAUTH_REQUIRED). */
export const TOKEN_INVALID = "TOKEN_INVALID";

const AUTH_FAILED = new Set([100, 101, 102, 200, 214, 277, 342, 343, 401, 2553, 2555]);
const INVALID_PARAMS: Array<[number, number]> = [
  [201, 213], [216, 218], [220, 221], [223, 223], [225, 225], [227, 230], [234, 236], [238, 238], [240, 252], [254, 254],
  [260, 267], [271, 272], [275, 276], [283, 288], [290, 290], [293, 295], [297, 297], [300, 304], [321, 321], [323, 341],
  [344, 353], [380, 382], [400, 400], [501, 511], [523, 523], [532, 532], [3017, 3019],
];

/** Maps a Withings body status to an error code; null = success. */
export function mapStatus(status: number): WithingsErrorCode | typeof TOKEN_INVALID | null {
  if (status === 0) return null;
  if (AUTH_FAILED.has(status)) return TOKEN_INVALID;
  if (status === 601) return "RATE_LIMITED";
  if (INVALID_PARAMS.some(([a, b]) => status >= a && status <= b)) return "BAD_PARAMS";
  return "BACKEND_UNAVAILABLE";
}

export type Params = Record<string, string | number | boolean | undefined | null>;

function form(params: Params): URLSearchParams {
  const f = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") f.set(k, String(v));
  return f;
}

const TIMEOUT_MS = 15_000;

/** One HTTP round trip; returns the `body` of a status-0 response. Never logs or echoes tokens. */
export async function withingsPost(
  fetchFn: typeof fetch,
  service: string,
  params: Params,
  accessToken?: string,
): Promise<unknown> {
  const endpoint = `${service}:${params.action ?? "?"}`;
  let res: Response;
  try {
    res = await fetchFn(`${API_BASE}/${service}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: form(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new WithingsError("BACKEND_UNAVAILABLE", `Withings request failed: ${(e as Error)?.name ?? "error"}`, { endpoint });
  }
  if (res.status === 429) {
    const ra = Number(res.headers.get("Retry-After"));
    throw new WithingsError("RATE_LIMITED", "Withings rate limit", { httpStatus: 429, endpoint, ...(ra > 0 ? { retryAfterSec: ra } : {}) });
  }
  if (res.status === 401 || res.status === 403) throw new WithingsError(TOKEN_INVALID as never, "Withings rejected the access token", { httpStatus: res.status, endpoint });
  if (!res.ok) throw new WithingsError("BACKEND_UNAVAILABLE", `Withings HTTP ${res.status}`, { httpStatus: res.status, endpoint });
  let json: { status?: unknown; body?: unknown; error?: unknown };
  try {
    json = (await res.json()) as typeof json;
  } catch {
    throw new WithingsError("SCHEMA_MISMATCH", "Withings returned a non-JSON response", { httpStatus: res.status, endpoint });
  }
  const status = typeof json?.status === "number" ? json.status : Number.NaN;
  if (!Number.isFinite(status)) throw new WithingsError("SCHEMA_MISMATCH", "Withings response has no status", { endpoint });
  const code = mapStatus(status);
  if (code === null) return json.body ?? {};
  const msg = typeof json.error === "string" ? json.error.slice(0, 200) : `Withings status ${status}`;
  throw new WithingsError(code as WithingsErrorCode, msg, { status, endpoint });
}

/** The authorize URL the owner's browser is sent to. */
export function authorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const u = new URL(AUTHORIZE_URL);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("scope", WITHINGS_SCOPES.join(","));
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  return u.href;
}

function parseTokens(body: unknown, now: number): OAuthTokens {
  const b = body as Record<string, unknown>;
  const accessToken = b?.access_token;
  const refreshToken = b?.refresh_token;
  const expiresIn = Number(b?.expires_in);
  if (typeof accessToken !== "string" || typeof refreshToken !== "string" || !accessToken || !refreshToken)
    throw new WithingsError("SCHEMA_MISMATCH", "Withings token response is missing tokens", { endpoint: "v2/oauth2:requesttoken" });
  return {
    accessToken,
    refreshToken,
    expiresAt: now + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 10_800) * 1000,
    userId: String(b.userid ?? ""),
    scope: typeof b.scope === "string" ? b.scope : "",
  };
}

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

/** Exchanges an authorization code (valid 30 s) for tokens. */
export async function exchangeCode(
  fetchFn: typeof fetch,
  creds: ClientCredentials,
  code: string,
  redirectUri: string,
  now = Date.now(),
): Promise<OAuthTokens> {
  const body = await withingsPost(fetchFn, "v2/oauth2", {
    action: "requesttoken",
    grant_type: "authorization_code",
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    code,
    redirect_uri: redirectUri,
  });
  return parseTokens(body, now);
}

/**
 * Uses a refresh token. Withings answers with a NEW refresh token; the caller must persist it before
 * using the access token. Any non-transient failure means the owner has to connect again.
 */
export async function refreshTokens(fetchFn: typeof fetch, creds: ClientCredentials, refreshToken: string, now = Date.now()): Promise<OAuthTokens> {
  try {
    const body = await withingsPost(fetchFn, "v2/oauth2", {
      action: "requesttoken",
      grant_type: "refresh_token",
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: refreshToken,
    });
    return parseTokens(body, now);
  } catch (e) {
    if (e instanceof WithingsError && (e.code === "BACKEND_UNAVAILABLE" || e.code === "RATE_LIMITED" || e.code === "SCHEMA_MISMATCH")) throw e;
    throw new WithingsError("REAUTH_REQUIRED", "Withings refused the refresh token; connect Withings again at /admin", {
      ...(e instanceof WithingsError ? e.details : {}),
      endpoint: "v2/oauth2:requesttoken",
    });
  }
}
