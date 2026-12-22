/**
 * Generates the Worker's auth secrets.
 *
 *   npx tsx scripts/setup-secrets.ts                    # prompts for the owner password (hidden)
 *   echo -n "$PW" | npx tsx scripts/setup-secrets.ts --password-stdin
 *   ... --dev-vars [--force]   also writes .dev.vars (refuses to overwrite without --force)
 *   ... --put                  runs `wrangler secret put` for each secret (values go over stdin)
 *   ... --keep-keys            only rehash the password / new TOTP; don't print new VAULT_ENC_KEY / COOKIE_SIGNING_KEY
 *
 * Outputs: OWNER_PASSWORD_HASH (PBKDF2-SHA256, 100k iterations), OWNER_TOTP_SECRET (base32, with an
 * otpauth:// URI for your authenticator app), VAULT_ENC_KEY and COOKIE_SIGNING_KEY (32 random bytes, base64).
 *
 * Note: changing VAULT_ENC_KEY makes the stored Withings client secret and tokens unreadable; re-enter the client at /admin and reconnect.
 */
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { hashPassword, verifyPassword } from "../src/auth/password.ts";
import { generateTotpSecret, otpauthUri, totp, verifyTotp } from "../src/auth/totp.ts";
import { bytesToB64, randomBytes } from "../src/vault/crypto.ts";

const args = new Set(process.argv.slice(2));
const MIN_PASSWORD = 12;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    let prompted = false;
    out._writeToOutput = (s: string) => {
      if (!prompted) {
        process.stdout.write(s);
        prompted = true;
      }
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

async function getPassword(): Promise<string> {
  if (args.has("--password-stdin")) return readStdin();
  if (!process.stdin.isTTY) throw new Error("No TTY: pipe the password with --password-stdin");
  const a = await promptHidden("Owner password: ");
  const b = await promptHidden("Repeat password: ");
  if (a !== b) throw new Error("Passwords don't match");
  return a;
}

async function main() {
  const password = await getPassword();
  if (password.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters`);

  const hash = await hashPassword(password);
  if (!(await verifyPassword(password, hash))) throw new Error("Self-check failed: hash does not verify");
  const totpSecret = generateTotpSecret();
  if ((await verifyTotp(totpSecret, await totp(totpSecret))) === null) throw new Error("Self-check failed: TOTP");

  const secrets: Record<string, string> = { OWNER_PASSWORD_HASH: hash, OWNER_TOTP_SECRET: totpSecret };
  if (!args.has("--keep-keys")) {
    secrets.VAULT_ENC_KEY = bytesToB64(randomBytes(32));
    secrets.COOKIE_SIGNING_KEY = bytesToB64(randomBytes(32));
  }

  console.log("\nAdd this to your authenticator app (scan as a QR code or paste the secret):");
  console.log(`  ${otpauthUri(totpSecret, "owner", "Withings MCP")}`);
  console.log(`  secret: ${totpSecret}\n`);

  if (args.has("--dev-vars")) {
    if (existsSync(".dev.vars") && !args.has("--force")) throw new Error(".dev.vars exists; pass --force to overwrite");
    writeFileSync(".dev.vars", Object.entries(secrets).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n") + "\n", { mode: 0o600 });
    console.log("Wrote .dev.vars (gitignored).\n");
  }

  if (args.has("--put")) {
    for (const [name, value] of Object.entries(secrets)) {
      const r = spawnSync("npx", ["wrangler", "secret", "put", name], { input: value, stdio: ["pipe", "inherit", "inherit"] });
      if (r.status !== 0) throw new Error(`wrangler secret put ${name} failed`);
    }
    console.log("All secrets uploaded with wrangler.");
  } else {
    console.log("Secrets (store them in your password manager; each line is NAME=value):");
    for (const [k, v] of Object.entries(secrets)) console.log(`  ${k}=${v}`);
    console.log("\nUpload each to Cloudflare (paste the value when prompted), or rerun with --put:");
    for (const k of Object.keys(secrets)) console.log(`  npx wrangler secret put ${k}`);
  }
  if (secrets.VAULT_ENC_KEY) console.log("\nIf you replaced VAULT_ENC_KEY on a running deployment, re-enter the Withings client at /admin and reconnect.");
}

main().catch((e) => {
  console.error(`setup-secrets: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
