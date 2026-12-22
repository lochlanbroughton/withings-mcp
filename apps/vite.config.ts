import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// vite-plugin-singlefile inlines one entry per build, so build:apps runs this once per app with APP set.
const app = process.env.APP ?? "body";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [tailwindcss(), viteSingleFile({ removeViteModuleLoader: true })],
  resolve: {
    alias: [{ find: /^@modelcontextprotocol\/ext-apps$/, replacement: "@modelcontextprotocol/ext-apps/app-with-deps" }],
  },
  build: {
    outDir: resolve(import.meta.dirname, "dist"),
    emptyOutDir: false,
    target: "es2022",
    rollupOptions: { input: resolve(import.meta.dirname, `${app}.html`) },
  },
});
