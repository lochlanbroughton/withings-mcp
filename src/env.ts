import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { WithingsVault } from "./vault/WithingsVault.ts";

/** Worker bindings, secrets and vars (see wrangler.jsonc and .dev.vars.example). */
export interface Env {
  OAUTH_KV: KVNamespace;
  WITHINGS_VAULT: DurableObjectNamespace<WithingsVault>;
  ASSETS: Fetcher;
  AUTH_RATE_LIMITER: RateLimit;
  MCP_RATE_LIMITER: RateLimit;
  /** Injected by OAuthProvider into the default handler. */
  OAUTH_PROVIDER: OAuthHelpers;

  /** PBKDF2 hash string: `pbkdf2-sha256$<iterations>$<salt b64>$<hash b64>` (scripts/setup-secrets.ts). */
  OWNER_PASSWORD_HASH: string;
  /** Base32 TOTP seed. */
  OWNER_TOTP_SECRET: string;
  /** 32 random bytes, base64. AES-256-GCM key for the vault. */
  VAULT_ENC_KEY: string;
  /** 32 random bytes, base64. HMAC key for CSRF, admin session and connect cookies. */
  COOKIE_SIGNING_KEY: string;

  /** Comma-separated extra hostnames allowed as browser Origin for /mcp. */
  ALLOWED_ORIGINS?: string;
  /** Optional: pins the public origin (e.g. https://withings-mcp.example.com) used in OAuth metadata and the Withings callback URL. */
  PUBLIC_URL?: string;
}
