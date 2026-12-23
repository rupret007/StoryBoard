import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

async function read(access) {
  const requests = [];
  const { default: Page } = loadWebModule("../src/app/(app)/summary/page.tsx", {
    imports: {
      "@/lib/api-server": {
        serverBandAccess: access,
        serverApiFetch: async (path, options) => {
          requests.push([path, options?.artistId, options?.cache]);
          throw new Error("Private transport failure");
        }
      },
      "./monthly-what-worked": {},
      "next/link": { default: "a" },
      "@storyboard/ui": { PageHeader: () => null, SurfaceCard: "div" }
    }
  });
  return { requests, html: renderToStaticMarkup(await Page()) };
}

test("Summary binds every server read to one resolved band and hides transport details", async () => {
  let selected = "first";
  const result = await read(async () => {
    const artistId = selected;
    selected = "second";
    return { artistId, artistName: "First", canManage: true };
  });
  assert.deepEqual(result.requests, ["/weekly-summary", "/dashboard/insights", "/monthly-summary"]
    .map(path => [path, "first", "no-store"]));
  assert.match(result.html, /role="alert"/);
  assert.doesNotMatch(result.html, /Private transport failure/);
});

test("Summary makes no fallback reads when the band cannot be verified", async () => {
  const result = await read(async () => { throw new Error("Private access details"); });
  assert.deepEqual(result.requests, []);
  assert.match(result.html, /role="alert"/);
  assert.doesNotMatch(result.html, /Private access details/);
});
