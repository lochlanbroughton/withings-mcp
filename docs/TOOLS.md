# Tools

All tools are read-only. Dates are `YYYY-MM-DD` in the time zone Withings reports for the account (learned from measurements or devices, else UTC). Ranges take a preset (`last_7_days`, `last_30_days`, `last_90_days`, `last_365_days`, and `all` where noted) or `start_date`/`end_date`. Every tool returns `structuredContent` that matches its output schema; errors come back as `{ error: { code, message, fix } }` with codes `NOT_CONNECTED`, `REAUTH_REQUIRED`, `RATE_LIMITED`, `NOT_FOUND`, `BACKEND_UNAVAILABLE`, `BAD_PARAMS` or `SCHEMA_MISMATCH`.

| Tool | Withings calls | What it returns |
| --- | --- | --- |
| `withings_connection_status` | none (vault only) | State (`unconfigured`, `not_connected`, `healthy`, `degraded`, `reauth_required`), token times, last success/error, rate-limit backoff, cache size, and a next step when unhealthy. |
| `withings_overview` | getmeas, getgoals, getactivity, getdevice | The best first call: 30-day body summary, the latest weigh-in however old (looked up over the last year, then all history), days since it, goal weight and distance to it, recent steps, devices, and flags (low battery, no weigh-in for 7+ days, weight changing 1 kg/week or faster). |
| `withings_body_composition_get` | getmeas, getgoals | Per-day weight, fat %, fat mass, fat-free mass, muscle, water and bone, plus `trend_weight_kg` (EWMA, α 0.1, decayed across gaps; 60 warm-up days fetched before the range). Summary: latest, first/min/max, change, 7- and 30-day trend change, weekly rate (least-squares over 28 days), fat and muscle mass change. `response_format: "detailed"` adds every weigh-in (max 400). Renders the body composition app. Ranges include `all`. |
| `withings_measurements_get` | getmeas | Raw weigh-ins for chosen measure types (default: all scale types), each with timestamp, source (`device`, `device_ambiguous`, `manual`) and decoded values. `include_goals` returns objectives instead (category 2). Ranges include `all`. |
| `withings_activity_daily_get` | getactivity | Daily steps, distance, elevation, calories and activity durations, up to 365 days. A scale-only account usually has no data, unless the Withings app counts phone steps; the tool says so. Days Withings reports as 0 steps and 0 distance are returned as no step data (null), with a note. |
| `withings_devices_get` | getdevice | Linked devices: type, model, battery, time zone, first and last sync, firmware. |
| `withings_goals_get` | getgoals | Goals from the Withings app: steps, sleep hours, target weight. |

## Prompts

- `weight_check_in`: a quick read of the last 30 days against the goal.
- `body_composition_review`: a longer review of fat and muscle change over a chosen range.

## MCP App

`ui://withings/body` (tool `withings_body_composition_get`): tiles (trend weight, last weigh-in, body fat, muscle mass, goal), a weight chart with weigh-in points, the trend line and the goal, charts for body fat %, muscle mass and water mass, a table view, and range buttons (30 days, 90 days, 1 year, all) that call the tool again.

## Caching and limits

- Responses are cached in the vault for at least 10 minutes (Withings' polling guidance), longer for ranges that ended in the past.
- On status 601 (rate limited) the server backs off and does not retry; cached data keeps working.
- One request makes at most 30 upstream calls.
