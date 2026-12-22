/** HTML for the /authorize consent page, plus the small page/escape/headers helpers /admin reuses. */

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"'`=/]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Security headers for every HTML page. `formOrigins` are extra form-action sources (the OAuth redirect origin). */
export function securityHeaders(formOrigins: string[] = []): Headers {
  const formAction = ["'self'", ...formOrigins.filter((o) => /^https?:\/\/[^\s;,'"]+$/.test(o))].join(" ");
  return new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    // Not "no-referrer": with it, browsers send `Origin: null` on same-origin form POSTs, which
    // sameOrigin() rejects (the admin and consent forms then fail with "The form expired").
    "Referrer-Policy": "same-origin",
    "Cache-Control": "no-store",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
}

const CSS = `
:root{color-scheme:light dark;--fg:#1b1f24;--muted:#5b6470;--bg:#f6f7f9;--card:#fff;--line:#d9dde3;--accent:#0b63ce;--warn:#8a5a00;--warnbg:#fff4d6;--err:#a4161a;--errbg:#fde8e8;--ok:#1d6b3a;--okbg:#e3f5ea}
@media (prefers-color-scheme:dark){:root{--fg:#e8eaed;--muted:#9aa3ad;--bg:#111418;--card:#1b1f24;--line:#2d333b;--accent:#5aa2ff;--warn:#ffd27a;--warnbg:#3a2e12;--err:#ffb3b3;--errbg:#3d1618;--ok:#9be2b3;--okbg:#14321f}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:34rem;margin:3rem auto;padding:0 1rem}main.wide{max-width:46rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1.5rem;margin-bottom:1rem}
h1{font-size:1.35rem;margin:0 0 .75rem}h2{font-size:1.05rem;margin:0 0 .75rem}
p{margin:.5rem 0}.muted{color:var(--muted);font-size:.9rem}code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85rem;word-break:break-all}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.35rem 1rem;margin:.75rem 0}dt{color:var(--muted)}dd{margin:0}
label{display:block;font-weight:600;margin:.9rem 0 .3rem}
input[type=password],input[type=text],input[type=date]{width:100%;padding:.6rem .7rem;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit}
.row{display:flex;gap:.6rem;flex-wrap:wrap;margin-top:1.2rem}
button{font:inherit;padding:.6rem 1.1rem;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button.danger{color:var(--err);border-color:var(--err)}
.banner{border-radius:8px;padding:.7rem .9rem;margin:.75rem 0}.warn{background:var(--warnbg);color:var(--warn)}.err{background:var(--errbg);color:var(--err)}.ok{background:var(--okbg);color:var(--ok)}
form.inline{display:inline}
`;

export function page(title: string, body: string, wide = false): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)}</title><style>${CSS}</style></head>
<body><main${wide ? ' class="wide"' : ""}>${body}</main></body></html>`;
}

/** Copies `from` into `into`, keeping every Set-Cookie separate. Our security headers win over Content-Type. */
export function mergeHeaders(into: Headers, from: Headers | undefined): Headers {
  if (!from) return into;
  for (const [k, v] of from) {
    const lk = k.toLowerCase();
    // Our CSP already has frame-ancestors 'none' and is stricter than the library's.
    if (lk === "set-cookie" || lk === "content-type" || lk === "content-security-policy") continue;
    into.set(k, v);
  }
  for (const c of from.getSetCookie()) into.append("Set-Cookie", c);
  return into;
}

export function htmlResponse(html: string, init: { status?: number; headers?: Headers; formOrigins?: string[] } = {}): Response {
  const headers = securityHeaders(init.formOrigins);
  mergeHeaders(headers, init.headers);
  return new Response(html, { status: init.status ?? 200, headers });
}

export function errorPage(title: string, message: string, status = 400): Response {
  return htmlResponse(page(title, `<div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></div>`), { status });
}

/** What the consent page shows; built from describeConsent() and carried signed between GET and POST. */
export interface ConsentView {
  clientName: string;
  clientId: string;
  /** Verified domain (CIMD clients only). */
  clientDomain?: string;
  redirectUri: string;
  redirectHost: string;
  redirectIsLoopback: boolean;
  scope: string[];
}

export function consentPage(v: ConsentView, form: { handle: string; csrf: string; ctx: string; error?: string }): string {
  const who = v.clientDomain
    ? `Published by <strong>${escapeHtml(v.clientDomain)}</strong> (verified by its client ID URL).`
    : `This app registered itself; its name is <strong>not verified</strong>.`;
  const scopes = v.scope.length ? v.scope : ["withings:read"];
  return page(
    `Authorize ${v.clientName}`,
    `<div class="card">
<h1>Allow <span class="mono">${escapeHtml(v.clientName)}</span> to read your Withings data?</h1>
<p class="muted">${who}</p>
<dl>
<dt>Client ID</dt><dd class="mono">${escapeHtml(v.clientId)}</dd>
<dt>Redirects to</dt><dd><strong>${escapeHtml(v.redirectHost)}</strong><br><span class="mono">${escapeHtml(v.redirectUri)}</span></dd>
<dt>Access</dt><dd>${scopes.map((s) => `<code>${escapeHtml(s)}</code>`).join(" ")} (read-only)</dd>
</dl>
${v.redirectIsLoopback ? `<div class="banner warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</div>` : ""}
${form.error ? `<div class="banner err" role="alert">${escapeHtml(form.error)}</div>` : ""}
<form method="post" action="/authorize" autocomplete="off">
<input type="hidden" name="handle" value="${escapeHtml(form.handle)}">
<input type="hidden" name="csrf" value="${escapeHtml(form.csrf)}">
<input type="hidden" name="ctx" value="${escapeHtml(form.ctx)}">
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" autofocus>
<label for="totp">Authenticator code</label>
<input id="totp" name="totp" type="text" inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7" autocomplete="one-time-code">
<div class="row"><button class="primary" type="submit" name="decision" value="approve">Approve</button>
<button type="submit" name="decision" value="deny" formnovalidate>Deny</button></div>
</form></div>
<p class="muted">Withings MCP · single-owner server</p>`,
  );
}
