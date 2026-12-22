import { WithingsError, type WithingsErrorCode } from "../withings/client.ts";

export type ToolErrorCode = WithingsErrorCode | "RANGE_TOO_LARGE" | "INTERNAL";

const FIX: Record<ToolErrorCode, string> = {
  NOT_CONNECTED: "Withings isn't connected yet. The owner saves the Withings app's client ID and secret and clicks 'Connect Withings' at /admin on this server.",
  REAUTH_REQUIRED: "Withings refused the stored login (revoked or expired). The owner clicks 'Connect Withings' at /admin on this server to log in again.",
  RATE_LIMITED: "Withings is rate limiting this server. Do not retry until retry_after_sec has passed; cached data may still be available with a narrower request.",
  NOT_FOUND: "Withings has no data for this request. Try another date range.",
  BACKEND_UNAVAILABLE: "Withings' API is unavailable right now. Try again in a few minutes.",
  BAD_PARAMS: "Fix the arguments as described and call again.",
  SCHEMA_MISMATCH: "Withings returned an unexpected shape. Report this; try response_format 'detailed' for raw fields.",
  RANGE_TOO_LARGE: "Narrow the date range and call again.",
  INTERNAL: "Unexpected server error. Try again; if it persists, check the server logs.",
};

export interface ToolErrorPayload {
  error: { code: ToolErrorCode; message: string; fix: string; retry_after_sec?: number };
}

export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

export function toErrorPayload(e: unknown): ToolErrorPayload {
  if (e instanceof ToolError)
    return { error: { code: e.code, message: e.message, fix: FIX[e.code], ...(e.retryAfterSec ? { retry_after_sec: e.retryAfterSec } : {}) } };
  if (e instanceof WithingsError && e.code in FIX)
    return {
      error: { code: e.code, message: e.message, fix: FIX[e.code], ...(e.details.retryAfterSec ? { retry_after_sec: e.details.retryAfterSec } : {}) },
    };
  return { error: { code: "INTERNAL", message: "Internal error", fix: FIX.INTERNAL } };
}
