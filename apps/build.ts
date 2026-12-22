import { execFileSync } from "node:child_process";
import { rmSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { resolve } from "node:path";
import { APPS } from "../src/apps/contract.ts";

const dir = import.meta.dirname;
const only = process.argv.slice(2);
const names = (Object.keys(APPS) as (keyof typeof APPS)[]).filter((n) => !only.length || only.includes(n));
if (!only.length) rmSync(resolve(dir, "dist"), { recursive: true, force: true });

for (const name of names) {
  execFileSync("npx", ["vite", "build", "--config", resolve(dir, "vite.config.ts"), "--logLevel", "warn"], {
    stdio: "inherit",
    env: { ...process.env, APP: name },
  });
  const html = readFileSync(resolve(dir, "dist", APPS[name].file));
  const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
  console.log(`${APPS[name].file}: ${kb(html.length)}, ${kb(gzipSync(html).length)} gzipped`);
}
