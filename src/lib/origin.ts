import type { Env } from "../env.ts";

/** The public origin: PUBLIC_URL when set, else the request's own origin. */
export function originOf(request: Request, env: Env): string {
  if (env.PUBLIC_URL) return new URL(env.PUBLIC_URL).origin;
  return new URL(request.url).origin;
}
