import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // Plain Node test runs: Durable Object base classes come from a shim.
      "cloudflare:workers": fileURLToPath(new URL("./tests/helpers/cloudflare-workers-shim.ts", import.meta.url)),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    // Inline packages that import `cloudflare:workers` so the alias above applies to them too.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
  },
});
