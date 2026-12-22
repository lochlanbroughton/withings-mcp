/**
 * Structured logging. Only the whitelisted fields below are ever logged: never bodies, tokens,
 * keys, or health values.
 */
export interface LogFields {
  cid?: string;
  event: string;
  tool?: string;
  endpointKey?: string;
  status?: number | string;
  latency_ms?: number;
  cache_hit?: boolean;
  code?: string;
}

const ALLOWED = new Set(["cid", "event", "tool", "endpointKey", "status", "latency_ms", "cache_hit", "code"]);

export function log(fields: LogFields): void {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) if (ALLOWED.has(k) && v !== undefined) safe[k] = v;
  console.log(JSON.stringify(safe));
}
