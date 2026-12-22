import { describe, expect, it } from "vitest";
import { fakeFetch, FakeVault, testDeps } from "../helpers/fakes.ts";
import { rpc } from "../helpers/mcp.ts";
import { APPS } from "../../src/apps/contract.ts";

const MIME = "text/html;profile=mcp-app";
const URIS = Object.values(APPS).map((a) => a.uri);

function assets(files: Record<string, string>) {
  const requested: string[] = [];
  return {
    requested,
    fetch: async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      requested.push(url);
      const name = new URL(url).pathname.slice(1);
      return name in files ? new Response(files[name], { headers: { "content-type": "text/html" } }) : new Response("nope", { status: 404 });
    },
  };
}

describe("MCP App resources", () => {
  it("lists the ui:// resources with the MCP App mime type", async () => {
    const { resources } = await rpc(testDeps(fakeFetch([])), "resources/list");
    for (const uri of URIS) {
      const r = resources.find((x: any) => x.uri === uri);
      expect(r, uri).toBeTruthy();
      expect(r.mimeType).toBe(MIME);
      expect(r._meta?.ui?.prefersBorder).toBe(true);
    }
  });

  it("serves the bundle from ASSETS", async () => {
    const a = assets({ "body.html": "<html>body app</html>" });
    const deps = testDeps(fakeFetch([]), new FakeVault(), { ASSETS: a as any });
    const r = await rpc(deps, "resources/read", { uri: "ui://withings/body" });
    expect(r.contents[0]).toMatchObject({ uri: "ui://withings/body", mimeType: MIME, text: "<html>body app</html>" });
    expect(a.requested).toEqual(["https://assets.local/body.html"]);
  });

  it("falls back to a placeholder when the bundle is missing or ASSETS is unbound", async () => {
    const withAssets = testDeps(fakeFetch([]), new FakeVault(), { ASSETS: assets({}) as any });
    const r1 = await rpc(withAssets, "resources/read", { uri: "ui://withings/body" });
    expect(r1.contents[0].text).toMatch(/isn't built/);
    const r2 = await rpc(testDeps(fakeFetch([])), "resources/read", { uri: "ui://withings/body" });
    expect(r2.contents[0]).toMatchObject({ mimeType: MIME });
    expect(r2.contents[0].text).toMatch(/isn't built/);
  });
});
