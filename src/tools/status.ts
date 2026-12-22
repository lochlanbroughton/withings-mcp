import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import type { VaultStatus } from "../vault/types.ts";
import { decode } from "../withings/meas.ts";

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const NEXT_STEP: Record<VaultStatus["state"], string | null> = {
  unconfigured: "No Withings app is configured. The owner saves the Withings client ID and secret at /admin on this server.",
  not_connected: "The Withings app is saved but no account is connected. The owner clicks 'Connect Withings' at /admin.",
  reauth_required: "Withings refused the stored login. The owner clicks 'Connect Withings' at /admin to log in again.",
  degraded: "Recent Withings calls failed. Data tools may still work from cache; try again in a few minutes.",
  healthy: null,
};

const SUMMARY: Record<VaultStatus["state"], string> = {
  unconfigured: "Not configured: no Withings app saved.",
  not_connected: "Withings app saved, account not connected.",
  reauth_required: "Withings login needs renewing.",
  degraded: "Connected, but recent Withings calls failed.",
  healthy: "Connected to Withings.",
};

export function statusPayload(s: VaultStatus, now = Date.now()) {
  const limited = s.rateLimitedUntil !== null && s.rateLimitedUntil > now;
  const retryAfter = limited ? Math.ceil((s.rateLimitedUntil! - now) / 1000) : null;
  let next = NEXT_STEP[s.state];
  if (!next && limited) next = `Withings is rate limiting this server; wait ${retryAfter} s before calling data tools.`;
  const summary = [SUMMARY[s.state], s.state === "degraded" && s.lastErrorCode ? `(${s.lastErrorCode})` : "", limited ? `Rate limited for ${retryAfter} s.` : ""]
    .filter(Boolean)
    .join(" ");
  return {
    state: s.state,
    healthy: s.state === "healthy" && !limited,
    summary,
    ...(next ? { next_step: next } : {}),
    connection: {
      client_configured: s.clientConfigured,
      connected_at: iso(s.connectedAt),
      scope: s.scope,
      access_token_expires_at: iso(s.accessExpiresAt),
      refresh_token_issued_at: iso(s.refreshIssuedAt),
    },
    last_success_at: iso(s.lastSuccessAt),
    last_error_at: iso(s.lastErrorAt),
    last_error_code: s.lastErrorCode,
    rate_limited_until: limited ? iso(s.rateLimitedUntil) : null,
    retry_after_sec: retryAfter,
    cache: { entries: s.cacheEntries, oldest_entry_at: iso(s.oldestCacheEntryAt) },
  };
}

const StatusOutput = z.object({
  state: z.enum(["unconfigured", "not_connected", "healthy", "degraded", "reauth_required"]),
  healthy: z.boolean(),
  summary: z.string().describe("One-line human summary"),
  next_step: z.string().optional().describe("What to do when not healthy"),
  connection: z.object({
    client_configured: z.boolean(),
    connected_at: z.string().nullable(),
    scope: z.string().nullable(),
    access_token_expires_at: z.string().nullable(),
    refresh_token_issued_at: z.string().nullable(),
  }),
  last_success_at: z.string().nullable(),
  last_error_at: z.string().nullable(),
  last_error_code: z.string().nullable(),
  rate_limited_until: z.string().nullable(),
  retry_after_sec: z.number().nullable(),
  cache: z.object({ entries: z.number(), oldest_entry_at: z.string().nullable() }),
});

const DevicesOutput = z.object({
  time_zone: z.string(),
  devices: z.array(
    z.object({
      type: z.string().nullable().describe("e.g. Scale, Blood Pressure Monitor, Activity Tracker"),
      model: z.string().nullable().describe("e.g. Body+"),
      battery: z.string().nullable().describe("high, medium or low"),
      time_zone: z.string().nullable(),
      first_session: z.string().nullable(),
      last_session: z.string().nullable().describe("Last time the device synced"),
      firmware: z.string().nullable(),
    }),
  ),
  notes,
});

const GoalsOutput = z.object({
  steps: z.number().nullable(),
  sleep_h: z.number().nullable(),
  weight_kg: z.number().nullable(),
});

export function registerStatusTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "withings_connection_status",
    title: "Withings connection status",
    description:
      "Health of this server's link to Withings, without calling Withings: state (healthy, degraded, unconfigured, not_connected, reauth_required), " +
      "when the account was connected, token timing, last success/error, any rate-limit window (retry_after_sec) and cache size. " +
      "`summary` is one line; `next_step` says how to fix an unhealthy state (usually: Connect Withings at /admin). " +
      "Call this first when other Withings tools fail with NOT_CONNECTED, REAUTH_REQUIRED or RATE_LIMITED.",
    input: z.object({}),
    output: StatusOutput,
    handler: async (_args, { vault }) => statusPayload(await vault.status()),
  });

  defineTool(server, deps, {
    name: "withings_devices_get",
    title: "Withings devices",
    description:
      "The Withings devices on the account (for example a Body+ scale): type, model, battery level (high/medium/low), timezone, " +
      "first and last sync time, firmware. Also returns the account timezone the other tools use for dates. Use it to explain missing data (a scale that hasn't synced) or low battery.",
    input: z.object({}),
    output: DevicesOutput,
    handler: async (_args, { withings }) => {
      const [devices, tz] = [await withings.devices(), await withings.timeZone()];
      const when = (s: number | null | undefined) => (s ? new Date(s * 1000).toISOString() : null);
      const out: z.input<typeof DevicesOutput> = {
        time_zone: tz,
        devices: devices.map((d) => ({
          type: d.type ?? null,
          model: d.model ?? null,
          battery: d.battery ?? null,
          time_zone: d.timezone ?? null,
          first_session: when(d.first_session_date),
          last_session: when(d.last_session_date),
          firmware: d.fw ?? null,
        })),
      };
      if (!devices.length) out.notes = ["No devices are linked to this Withings account."];
      return out;
    },
  });

  defineTool(server, deps, {
    name: "withings_goals_get",
    title: "Withings goals",
    description: "The goals set in the Withings app: daily steps, sleep duration (hours) and target weight (kg). Null when not set.",
    input: z.object({}),
    output: GoalsOutput,
    handler: async (_args, { withings }) => {
      const g = await withings.goals();
      return {
        steps: g.steps ?? null,
        sleep_h: g.sleep ? Math.round((g.sleep / 3600) * 10) / 10 : null,
        weight_kg: g.weight ? decode(g.weight.value, g.weight.unit) : null,
      };
    },
  });
}
