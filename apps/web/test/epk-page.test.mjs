import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const folder = "../src/app/(app)/band/epk";
const artistId = "test-band";
const empty = shared.buildEpk({ name: "Test Band", bookingProfile: null, bandMembers: [] });
const partial = { ...empty, bookingPitch: "Test Band plays original music." };

async function renderPage(epk) {
  const actions = loadWebModule(`${folder}/epk-actions.tsx`);
  const { default: PressKitPage } = loadWebModule(`${folder}/page.tsx`, {
    imports: {
      "@/components/json-ld-export": loadWebModule("../src/components/json-ld-export.tsx"),
      "@/components/first-run-checklist": { PressKitReview: "press-kit-review" },
      "@/lib/api-server": {
        serverBandAccess: async () => ({ artistId, role: "viewer" }),
        serverApiFetch: async (path, options) => {
          assert.equal(path, "/epk");
          assert.equal(options.artistId, artistId);
          assert.equal(options.cache, "no-store");
          if (!epk) throw new Error("Example load error");
          return epk;
        }
      },
      "@storyboard/ui": { PageHeader: ({ title }) => createElement("h1", null, title) },
      "next/link": { default: "a" },
      "./epk-actions": actions,
      "./epk-print.css": {}
    }
  });
  return renderToStaticMarkup(await PressKitPage());
}

test("an empty press kit shows the band and links each missing section to its profile", async () => {
  const html = await renderPage(empty);
  assert.match(html, /<h1>Press kit<\/h1>/);
  assert.match(html, /Test Band/);
  assert.match(html, /Add details to build your press kit/);
  assert.match(html, /Export band structured data/);
  assert.match(html, /MusicGroup/);
  assert.match(html, /download="music-group\.jsonld"/);
  for (const { hint } of empty.completeness) {
    assert.match(html, new RegExp(`href="/band"[^>]*>${hint}</a>`));
  }
  assert.doesNotMatch(html, /Copy as text|Print \/ save as PDF/);
});

test("a partial kit can be exported and a failed request shows a load error", async () => {
  const preview = await renderPage(partial);
  assert.match(preview, /Test Band plays original music/);
  assert.match(preview, /Complete your press kit/);
  assert.match(preview, /Print \/ save as PDF/);
  assert.match(preview, /Copy as text/);

  const unavailable = await renderPage(null);
  assert.match(unavailable, /role="alert"[^>]*>Your press kit could not be loaded/);
  assert.doesNotMatch(unavailable, /Add details to build your press kit/);
});

test("the export controls print and copy the current kit, with selectable text if clipboard access fails", async () => {
  let mounted;
  let printed = 0;
  let copied;
  let denyClipboard = false;
  const { EpkActions } = loadWebModule(`${folder}/epk-actions.tsx`, {
    imports: { react: { useState: (initial) => mounted.useState(initial) } },
    globals: {
      window: { print: () => printed++ },
      navigator: { clipboard: { writeText: async (value) => {
        if (denyClipboard) throw new Error("Example clipboard error");
        copied = value;
      } } }
    }
  });
  mounted = mountComponent(EpkActions);
  const render = () => elements(mounted.render({ epk: partial }));
  const [print, copy] = render().filter(({ type }) => type === "button");
  print.props.onClick();
  await copy.props.onClick();
  assert.equal(printed, 1);
  assert.equal(copied, "Test Band\n\nTest Band plays original music.");
  assert.equal(render().find(({ props }) => props.role === "status").props.children, "Press kit text copied.");

  denyClipboard = true;
  await copy.props.onClick();
  const text = render().find(({ type }) => type === "textarea");
  assert.equal(text.props.value, copied);
  assert.equal(text.props.readOnly, true);
});
