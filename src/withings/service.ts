import { z } from "zod";
import { TOKEN_INVALID, WithingsError, withingsPost, type Params, type WithingsErrorCode } from "./client.ts";
import { GetactivityBody, GetdeviceBody, GetgoalsBody, GetmeasBody, type ActivityDay, type MeasureGroup } from "./schemas.ts";
import { addDays, todayIn, type Ymd } from "../lib/dates.ts";
import { log } from "../lib/log.ts";
import type { VaultApi } from "../vault/types.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Upper bound on upstream calls in one tool call (Workers free plan allows 50 subrequests). */
export const MAX_UPSTREAM_CALLS = 30;
/** Withings asks for at most one poll per user every 10 minutes: recent data is never cached for less. */
export const MIN_TTL_MS = 10 * MIN;
const TZ_CACHE_KEY = "meta:timezone";

/** Cache TTL for a dated request: recent data 10 min, yesterday 1 h, older 7 days. */
export function ttlForEnd(end: Ymd, today: Ymd): number {
  if (end >= today) return MIN_TTL_MS;
  if (end >= addDays(today, -1)) return HOUR;
  return 7 * DAY;
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/** Epoch seconds of local midnight starting `d` in `timeZone`. */
export function startOfDayEpoch(d: Ymd, timeZone: string): number {
  // Find the UTC instant whose local date-time is d 00:00 (two passes handle DST shifts).
  let guess = Date.parse(`${d}T00:00:00Z`);
  for (let i = 0; i < 2; i++) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
        .formatToParts(new Date(guess))
        .map((p) => [p.type, p.value]),
    );
    const local = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
    guess -= local - Date.parse(`${d}T00:00:00Z`);
  }
  return Math.floor(guess / 1000);
}

/** Local YYYY-MM-DD of an epoch-seconds timestamp. */
export function localDate(epochSec: number, timeZone: string): Ymd {
  return todayIn(timeZone, new Date(epochSec * 1000));
}

const VAULT_CODES = new Set<WithingsErrorCode>(["NOT_CONNECTED", "REAUTH_REQUIRED", "RATE_LIMITED", "BACKEND_UNAVAILABLE", "BAD_PARAMS"]);

/** The WithingsError code a vault RPC error carries as a `CODE: message` prefix, if any. */
export function vaultErrorCode(e: unknown): WithingsErrorCode | null {
  const m = e instanceof Error ? /^([A-Z_]+): /.exec(e.message) : null;
  return m && VAULT_CODES.has(m[1] as WithingsErrorCode) ? (m[1] as WithingsErrorCode) : null;
}

export interface GetOptions {
  /** Bypass the cache (still writes the fresh result). Never goes under the 10-minute poll floor for today. */
  fresh?: boolean;
}

/**
 * The cached, rate-limit-aware Withings access used by every tool. One instance per tool call.
 * - Never retries a rate limit: records `rateLimitedUntil` in the vault and fails fast until then.
 * - Transient errors: one retry with jitter. A refused access token: one forced refresh, then REAUTH_REQUIRED.
 */
export class WithingsService {
  #calls = 0;
  #timeZone?: string;
  cacheHits = 0;
  readonly #fetch: typeof fetch;

  constructor(
    readonly vault: VaultApi,
    readonly opts: { fetch?: typeof fetch; cid?: string; tool?: string } = {},
  ) {
    this.#fetch = opts.fetch ?? ((...a) => fetch(...a));
  }

  get upstreamCalls() {
    return this.#calls;
  }

  /** The account's IANA timezone (learned from Getmeas/Getdevice responses), else UTC. */
  async timeZone(): Promise<string> {
    if (this.#timeZone) return this.#timeZone;
    const hit = await this.vault.cacheGet(TZ_CACHE_KEY);
    if (typeof hit?.value === "string" && isValidZone(hit.value)) return (this.#timeZone = hit.value);
    try {
      const devices = await this.devices();
      const tz = devices.find((d) => d.timezone && isValidZone(d.timezone))?.timezone;
      if (tz) await this.#rememberZone(tz);
    } catch {
      /* fall back to UTC */
    }
    return (this.#timeZone ??= "UTC");
  }

  async #rememberZone(tz: string | undefined) {
    if (!tz || !isValidZone(tz) || tz === this.#timeZone) return;
    this.#timeZone = tz;
    await this.vault.cachePut(TZ_CACHE_KEY, tz, 7 * DAY);
  }

  async today(): Promise<Ymd> {
    return todayIn(await this.timeZone());
  }

  /** One cached call. `schema` validates (and defaults) the body. */
  async call<T>(service: string, params: Params, schema: z.ZodType<T>, ttlMs: number, opts: GetOptions = {}): Promise<T> {
    const ck = `${service}:${stableStringify(params)}`;
    if (!opts.fresh) {
      const hit = await this.vault.cacheGet(ck);
      if (hit) {
        this.cacheHits++;
        log({ cid: this.opts.cid, event: "withings.get", tool: this.opts.tool, endpointKey: `${service}:${params.action}`, cache_hit: true });
        return hit.value as T;
      }
    }
    const raw = await this.#upstream(`${service}:${params.action}`, (token) => withingsPost(this.#fetch, service, params, token));
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new WithingsError("SCHEMA_MISMATCH", `Unexpected Withings response for ${service} ${params.action}`, { endpoint: `${service}:${params.action}` });
    await this.vault.cachePut(ck, parsed.data, Math.max(ttlMs, MIN_TTL_MS));
    return parsed.data;
  }

  /** Measure groups between two local dates (inclusive), all pages, oldest first. */
  async measures(start: Ymd, end: Ymd, meastypes: readonly number[], opts: GetOptions & { category?: 1 | 2 } = {}): Promise<MeasureGroup[]> {
    const tz = await this.timeZone();
    const today = todayIn(tz);
    const startdate = startOfDayEpoch(start, tz);
    const enddate = startOfDayEpoch(addDays(end, 1), tz) - 1;
    const groups: MeasureGroup[] = [];
    let offset: number | undefined;
    for (let page = 0; page < 20; page++) {
      const body = await this.call(
        "measure",
        { action: "getmeas", meastypes: [...meastypes].sort((a, b) => a - b).join(","), category: opts.category ?? 1, startdate, enddate, offset },
        GetmeasBody,
        ttlForEnd(end, today),
        opts,
      );
      await this.#rememberZone(body.timezone);
      groups.push(...body.measuregrps);
      const more = body.more === true || body.more === 1;
      if (!more || body.offset === undefined || body.offset === offset) break;
      offset = body.offset;
    }
    const seen = new Set<number>();
    return groups.filter((g) => (seen.has(g.grpid) ? false : (seen.add(g.grpid), true))).sort((a, b) => a.date - b.date);
  }

  /** Daily activity rows between two dates (inclusive), all pages. */
  async activity(start: Ymd, end: Ymd, opts: GetOptions = {}): Promise<ActivityDay[]> {
    const today = await this.today();
    const out: ActivityDay[] = [];
    let offset: number | undefined;
    for (let page = 0; page < 10; page++) {
      const body = await this.call(
        "v2/measure",
        {
          action: "getactivity",
          startdateymd: start,
          enddateymd: end,
          offset,
          data_fields: "steps,distance,elevation,soft,moderate,intense,active,calories,totalcalories,hr_average,hr_min,hr_max",
        },
        GetactivityBody,
        ttlForEnd(end, today),
        opts,
      );
      out.push(...body.activities);
      const more = body.more === true || body.more === 1;
      if (!more || body.offset === undefined || body.offset === offset) break;
      offset = body.offset;
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  async devices(opts: GetOptions = {}) {
    return (await this.call("v2/user", { action: "getdevice" }, GetdeviceBody, HOUR, opts)).devices;
  }

  async goals(opts: GetOptions = {}) {
    return (await this.call("v2/user", { action: "getgoals" }, GetgoalsBody, DAY, opts)).goals;
  }

  async #upstream<T>(endpointKey: string, fn: (accessToken: string) => Promise<T>): Promise<T> {
    const status = await this.vault.status();
    if (status.rateLimitedUntil && status.rateLimitedUntil > Date.now())
      throw new WithingsError("RATE_LIMITED", "Withings rate limit in effect; try again later", {
        retryAfterSec: Math.ceil((status.rateLimitedUntil - Date.now()) / 1000),
        endpoint: endpointKey,
      });
    if (status.state === "unconfigured" || status.state === "not_connected")
      throw new WithingsError("NOT_CONNECTED", "Withings is not connected yet. Connect it at /admin on this server.");
    if (status.state === "reauth_required")
      throw new WithingsError("REAUTH_REQUIRED", "Withings refused the stored login. Connect Withings again at /admin.");

    let forced = false;
    for (let attempt = 0; ; attempt++) {
      if (this.#calls >= MAX_UPSTREAM_CALLS)
        throw new WithingsError("BAD_PARAMS", `This request needs more than ${MAX_UPSTREAM_CALLS} Withings calls; narrow the date range`);
      const t0 = Date.now();
      let token: string;
      try {
        token = (await this.vault.bearer(forced)).accessToken;
      } catch (e) {
        throw await this.#fromVault(e, endpointKey);
      }
      this.#calls++;
      try {
        const v = await fn(token);
        log({ cid: this.opts.cid, event: "withings.get", tool: this.opts.tool, endpointKey, status: 0, latency_ms: Date.now() - t0, cache_hit: false });
        await this.vault.report({ ok: true });
        return v;
      } catch (e) {
        const err = e instanceof WithingsError ? e : new WithingsError("BACKEND_UNAVAILABLE", e instanceof Error ? e.message : String(e));
        log({ cid: this.opts.cid, event: "withings.get", tool: this.opts.tool, endpointKey, status: err.details.status ?? err.details.httpStatus, latency_ms: Date.now() - t0, code: err.code });
        if ((err.code as string) === TOKEN_INVALID) {
          if (!forced) {
            forced = true;
            continue;
          }
          await this.vault.report({ ok: false, code: "REAUTH_REQUIRED" });
          throw new WithingsError("REAUTH_REQUIRED", "Withings refused a freshly refreshed access token. Connect Withings again at /admin.", { endpoint: endpointKey });
        }
        if (err.code === "BACKEND_UNAVAILABLE" && attempt === 0) {
          await new Promise((r) => setTimeout(r, 250 + Math.random() * 500));
          continue;
        }
        if (err.code === "RATE_LIMITED" || err.code === "BACKEND_UNAVAILABLE")
          await this.vault.report({ ok: false, code: err.code, status: err.details.status, retryAfterSec: err.details.retryAfterSec });
        throw err;
      }
    }
  }

  async #fromVault(e: unknown, endpointKey: string): Promise<WithingsError> {
    if (e instanceof WithingsError) return e;
    const code = vaultErrorCode(e) ?? "BACKEND_UNAVAILABLE";
    const rl = code === "RATE_LIMITED" ? (await this.vault.status()).rateLimitedUntil : null;
    return new WithingsError(code, (e as Error)?.message?.replace(/^[A-Z_]+: /, "") ?? "Vault error", {
      endpoint: endpointKey,
      ...(rl ? { retryAfterSec: Math.max(1, Math.ceil((rl - Date.now()) / 1000)) } : {}),
    });
  }
}

export function isValidZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
