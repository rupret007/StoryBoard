import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sidebar = readFileSync(join(root, "src/components/app-sidebar.tsx"), "utf8");
test("S03 phone header badge uses the shared word-or-number helper, never a mystery mark", () => {
  assert.match(sidebar, /approvalCountBadgeText/);
  assert.match(sidebar, /const headerBadge = approvalCountBadgeText\(approvalAttention\)/);
  assert.match(sidebar, /data-testid="approval-count-badge"/);
  assert.match(sidebar, /\{headerBadge\}/);
  assert.doesNotMatch(sidebar, /\?\? ["']\?["']/);
  assert.doesNotMatch(sidebar, /attentionTotal \?\? /);
  assert.doesNotMatch(sidebar, />\s*\?\s*</);
});

function renderNav(pathname, { mobile = false, open = false, showTeamLink = false } = {}) {
  const { AppSidebar, MobileAppNav } = loadWebModule("../src/components/app-sidebar.tsx", {
    globals: { window: { location: { search: "" } } },
    imports: {
      "@/components/operator-session": { BandSwitcher: () => createElement("select", { "aria-label": "Band" }) },
      "next/navigation": { usePathname: () => pathname },
      "next/link": { default: "a" },
      react: { useState: () => [open, () => {}], useRef: () => ({ current: null }), useId: () => "nav", useEffect() {} }
    }
  });
  return renderToStaticMarkup(createElement(mobile ? MobileAppNav : AppSidebar, {
    approvalAttention: null, memberships: [], currentArtistId: null, showTeamLink
  }));
}

test("desktop provides five direct links with the switcher above them", () => {
  const html = renderNav("/operations/events/example");
  const main = html.match(/<nav[^>]*aria-label="Main"[^>]*>(.*?)<\/nav>/)[1];
  assert.deepEqual([...main.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
    ["/dashboard", "/booking", "/operations", "/social", "/duder"]);
  assert.match(main, /href="\/operations" aria-current="page"/);
  assert.ok(html.indexOf('aria-label="Band"') < html.indexOf("<nav"));
});

test("each header has a named menu with role-aware workspace tools", () => {
  for (const mobile of [true, false]) {
    const html = renderNav("/settings", { mobile, open: true });
    assert.match(html, /aria-label="Band"/);
    assert.match(html, /aria-label="Menu" aria-haspopup="dialog"/);
    assert.match(html, /<dialog id="nav" aria-modal="true"/);
    assert.match(html, /aria-label="Close menu"/);
    assert.match(html, /href="\/settings"[^>]*aria-current="page"/);
    assert.equal(html.split('href="/setup"').length, 2);
    assert.doesNotMatch(html, /href="\/team"/);
    assert.match(renderNav("/team", { mobile, open: true, showTeamLink: true }), /href="\/team"[^>]*aria-current="page"/);
  }
});
