import { McpServer } from "@modelcontextprotocol/server";
import type { ServerDeps } from "./register.ts";
import { registerStatusTools } from "../tools/status.ts";
import { registerBodyTools } from "../tools/body.ts";
import { registerActivityTools } from "../tools/activity.ts";
import { registerOverviewTools } from "../tools/overview.ts";
import { registerPrompts } from "../prompts/index.ts";
import { registerAppResources } from "../apps/register.ts";

export const SERVER_INFO = { name: "withings-mcp", version: "0.1.0" } as const;

const INSTRUCTIONS = `Read-only access to the owner's Withings data (smart scale weight and body composition, plus any activity Withings records) through the official Withings Public API.
Dates are YYYY-MM-DD in the account's timezone, or presets like 'last_30_days'.
Start with withings_overview for broad questions and withings_body_composition_get for weight trends; prefer trend_weight_kg over single weigh-ins when judging progress.
Withings data refreshes at most every 10 minutes. On RATE_LIMITED, do not retry before retry_after_sec. Don't give medical diagnoses.`;

/** A fresh McpServer per request (stateless), with every tool, prompt and app registered. */
export function buildServer(deps: ServerDeps): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  registerStatusTools(server, deps);
  registerOverviewTools(server, deps);
  registerBodyTools(server, deps);
  registerActivityTools(server, deps);
  registerPrompts(server);
  registerAppResources(server, deps);
  return server;
}
