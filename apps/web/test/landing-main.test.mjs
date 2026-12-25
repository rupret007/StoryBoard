import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadWebModule } from "./component-harness.mjs";

const { createElement } = createRequire(import.meta.url)("react");
const { renderToStaticMarkup } = createRequire(import.meta.url)("react-dom/server");

const { default: LandingPage } = loadWebModule("../src/app/(public)/page.tsx", {
  imports: { "@/components/landing/waitlist-inline-form": { WaitlistInlineForm: () => createElement("form") } },
  globals: { process, URL }
});
const html = renderToStaticMarkup(createElement(LandingPage));

test("the signed-out home page has exactly one main landmark around its content", () => {
  assert.equal((html.match(/<main[\s>]/g) ?? []).length, 1);
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  assert.match(main, /<h1[\s>]/);
  assert.match(main, /What BandDuder does/);
  assert.doesNotMatch(main, /<footer[\s>]/);
});

test("home page screenshots reserve their real shape before they load", () => {
  const images = html.match(/<img[^>]*src="\/landing\/[^>]*>/g) ?? [];
  assert.equal(images.length, 4);
  for (const image of images) {
    const file = readFileSync(new URL(`../public${image.match(/src="([^"]+)"/)[1]}`, import.meta.url));
    assert.equal(Number(image.match(/width="(\d+)"/)?.[1]), file.readUInt32BE(16), image);
    assert.equal(Number(image.match(/height="(\d+)"/)?.[1]), file.readUInt32BE(20), image);
  }
});
