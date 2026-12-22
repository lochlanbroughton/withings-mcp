/** /admin pages. Every dynamic value is escaped; the client secret and tokens are never rendered. */
import { escapeHtml, page } from "../auth/consent.html.ts";
import type { VaultStatus } from "../vault/types.ts";

const fmt = (ms: number | null) => (ms === null ? "never" : new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC"));

const MESSAGES: Record<string, { cls: "ok" | "err" | "warn"; text: string }> = {
  client_saved: { cls: "ok", text: "Withings app saved. Now connect your Withings account." },
  connected: { cls: "ok", text: "Withings connected." },
  connect_denied: { cls: "warn", text: "Withings access was not granted." },
  connect_failed: { cls: "err", text: "Connecting Withings failed. Try again; the code from Withings is only valid for 30 seconds." },
  disconnected: { cls: "ok", text: "Withings disconnected: tokens and cached data deleted. The app credentials are kept." },
  wiped: { cls: "ok", text: "Everything deleted: app credentials, tokens and cache." },
  cache_cleared: { cls: "ok", text: "Cache cleared." },
  test_ok: { cls: "ok", text: "Connection test passed: Withings issued a fresh access token." },
  test_failed: { cls: "err", text: "Connection test failed." },
  bad_client: { cls: "err", text: "Enter both the client ID and the client secret (no spaces)." },
  confirm_wipe: { cls: "err", text: "Tick the confirmation box to wipe." },
  csrf: { cls: "err", text: "The form expired. Try again." },
  logged_out: { cls: "ok", text: "Signed out." },
};

export function messageBanner(msg: string | null, code?: string | null): string {
  const m = msg ? MESSAGES[msg] : undefined;
  if (!m) return "";
  const suffix = code && /^[A-Z_]{1,40}$/.test(code) ? ` Error code: <code>${escapeHtml(code)}</code>.` : "";
  return `<div class="banner ${m.cls}" role="status">${escapeHtml(m.text)}${suffix}</div>`;
}

export function loginPage(opts: { csrf: string; error?: string; msg?: string | null }): string {
  return page(
    "Withings MCP admin",
    `<div class="card"><h1>Withings MCP admin</h1>
${messageBanner(opts.msg ?? null)}
${opts.error ? `<div class="banner err" role="alert">${escapeHtml(opts.error)}</div>` : ""}
<form method="post" action="/admin/login" autocomplete="off">
<input type="hidden" name="csrf" value="${escapeHtml(opts.csrf)}">
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" autofocus>
<label for="totp">Authenticator code</label>
<input id="totp" name="totp" type="text" inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7" autocomplete="one-time-code">
<div class="row"><button class="primary" type="submit">Sign in</button></div>
</form></div>`,
  );
}

const STATE_TEXT: Record<VaultStatus["state"], string> = {
  unconfigured: "No Withings app saved",
  not_connected: "Withings account not connected",
  healthy: "Healthy",
  degraded: "Degraded (recent Withings errors)",
  reauth_required: "Withings login needs renewing",
};

function hidden(csrf: string) {
  return `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
}

export function dashboardPage(s: VaultStatus, opts: { csrf: string; msg?: string | null; code?: string | null; sessionExp: number; callbackUrl: string }): string {
  const banners: string[] = [];
  if (s.state === "unconfigured") banners.push(`<div class="banner warn">Step 1: save your Withings app's client ID and secret below.</div>`);
  else if (s.state === "not_connected") banners.push(`<div class="banner warn">Step 2: click <strong>Connect Withings</strong> and approve access.</div>`);
  else if (s.state === "reauth_required") banners.push(`<div class="banner err">Withings refused the stored login. Click <strong>Connect Withings</strong> to log in again.</div>`);
  if (s.rateLimitedUntil) banners.push(`<div class="banner warn">Rate limited by Withings until ${escapeHtml(fmt(s.rateLimitedUntil))}.</div>`);
  const connected = s.connectedAt !== null && s.state !== "unconfigured";

  return page(
    "Withings MCP admin",
    `<div class="card"><h1>Withings MCP admin</h1>
${messageBanner(opts.msg ?? null, opts.code)}
${banners.join("\n")}
<dl>
<dt>State</dt><dd><strong>${escapeHtml(STATE_TEXT[s.state])}</strong> <code>${escapeHtml(s.state)}</code></dd>
<dt>Withings app</dt><dd>${s.clientConfigured ? `client ID <code>${escapeHtml(s.clientIdHint ?? "")}</code>` : "not saved"}</dd>
<dt>Connected</dt><dd>${connected ? `${escapeHtml(fmt(s.connectedAt))}${s.scope ? `, scopes <code>${escapeHtml(s.scope)}</code>` : ""}` : "no"}</dd>
<dt>Refresh token issued</dt><dd>${escapeHtml(fmt(s.refreshIssuedAt))}</dd>
<dt>Last success</dt><dd>${escapeHtml(fmt(s.lastSuccessAt))}</dd>
<dt>Last error</dt><dd>${escapeHtml(fmt(s.lastErrorAt))}${s.lastErrorCode ? ` <code>${escapeHtml(s.lastErrorCode)}</code>` : ""}</dd>
<dt>Rate limited until</dt><dd>${s.rateLimitedUntil ? escapeHtml(fmt(s.rateLimitedUntil)) : "not limited"}</dd>
<dt>Cache</dt><dd>${escapeHtml(s.cacheEntries)} entries${s.oldestCacheEntryAt ? `, oldest ${escapeHtml(fmt(s.oldestCacheEntryAt))}` : ""}</dd>
</dl>
<div class="row">
${s.clientConfigured ? `<form class="inline" method="post" action="/admin/withings/connect">${hidden(opts.csrf)}<button class="primary" type="submit">${connected ? "Reconnect Withings" : "Connect Withings"}</button></form>` : ""}
${connected ? `<form class="inline" method="post" action="/admin/withings/test">${hidden(opts.csrf)}<button type="submit">Test connection</button></form>` : ""}
<form class="inline" method="post" action="/admin/cache/clear">${hidden(opts.csrf)}<button type="submit">Clear cache</button></form>
<form class="inline" method="post" action="/admin/logout">${hidden(opts.csrf)}<button type="submit">Sign out</button></form>
</div></div>

<div class="card"><h2>Withings app</h2>
<p class="muted">Create an app in the <a href="https://developer.withings.com/dashboard/" rel="noopener noreferrer" target="_blank">Withings developer dashboard</a> with this callback URL:</p>
<p><code>${escapeHtml(opts.callbackUrl)}</code></p>
<p class="muted">The secret is encrypted (AES-256-GCM) before it is stored and is never shown again. Saving a new app disconnects the current account.</p>
<form method="post" action="/admin/client" autocomplete="off">${hidden(opts.csrf)}
<label for="clientId">Client ID</label>
<input id="clientId" name="clientId" type="text" autocomplete="off" spellcheck="false" required>
<label for="clientSecret">Client secret</label>
<input id="clientSecret" name="clientSecret" type="password" autocomplete="off" spellcheck="false" required>
<div class="row"><button class="primary" type="submit">Save app</button></div>
</form></div>

<div class="card"><h2>Disconnect or wipe</h2>
${connected ? `<form method="post" action="/admin/withings/disconnect">${hidden(opts.csrf)}<p class="muted">Deletes the Withings tokens and cached data, keeps the app credentials. To revoke access on Withings' side too, remove the app in your Withings account settings.</p><div class="row"><button type="submit">Disconnect Withings</button></div></form>` : ""}
<form method="post" action="/admin/wipe">${hidden(opts.csrf)}
<p class="muted">Deletes the app credentials, tokens and all cached Withings data.</p>
<label><input type="checkbox" name="confirm" value="yes"> I understand the server will stop working until it is set up again</label>
<div class="row"><button class="danger" type="submit">Wipe everything</button></div>
</form></div>
<p class="muted">Session ends ${escapeHtml(fmt(opts.sessionExp * 1000))}.</p>`,
    true,
  );
}
