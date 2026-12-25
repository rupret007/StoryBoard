import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const BRAND_URL = "https://bandduder.com";
const shared = { BRAND_URL };

function load(path) {
  return loadWebModule(path, { imports: { "@storyboard/shared": shared } });
}

test("sitemap lists only the public search pages", () => {
  const entries = load("../src/app/sitemap.ts").default();
  assert.deepEqual(
    JSON.parse(JSON.stringify(entries.map((entry) => entry.url))),
    [BRAND_URL, `${BRAND_URL}/privacy`, `${BRAND_URL}/terms`]
  );
  const joined = entries.map((entry) => entry.url).join("\n");
  for (const leaked of ["/login", "/signin", "/onboarding", "/dashboard", "/offline-show", "/invite"]) {
    assert.equal(joined.includes(leaked), false, leaked);
  }
});

test("robots.txt points crawlers at the public sitemap", () => {
  const robots = load("../src/app/robots.ts").default();
  assert.equal(robots.sitemap, `${BRAND_URL}/sitemap.xml`);
  assert.equal(robots.rules.userAgent, "*");
  assert.equal(robots.rules.allow, "/");
});
