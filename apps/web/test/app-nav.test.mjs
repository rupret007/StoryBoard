import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sidebar = readFileSync(join(root, "src/components/app-sidebar.tsx"), "utf8");
const { APP_NAV_LINKS, APP_NAV_MOBILE_ROOT_MAX_ROWS, mobileNavClusterRows, mobileNavRootRows } =
  createRequire(import.meta.url)("@storyboard/shared");

test("S03 phone header badge uses the shared word-or-number helper, never a mystery mark", () => {
  assert.match(sidebar, /approvalCountBadgeText/);
  assert.match(sidebar, /const headerBadge = approvalCountBadgeText\(approvalAttention\)/);
  assert.match(sidebar, /data-testid="approval-count-badge"/);
  assert.match(sidebar, /\{headerBadge\}/);
  assert.doesNotMatch(sidebar, /\?\? ["']\?["']/);
  assert.doesNotMatch(sidebar, /attentionTotal \?\? /);
  assert.doesNotMatch(sidebar, />\s*\?\s*</);
});

function renderNav(pathname, { screen, showTeamLink = false } = {}) {
  const state = screen ? [true, screen] : [];
  let nextId = 0;
  const { AppSidebar, MobileAppNav } = loadWebModule("../src/components/app-sidebar.tsx", {
    imports: {
      "@/components/operator-session": { OperatorSession: () => null },
      "next/navigation": { usePathname: () => pathname },
      "next/link": { default: "a" },
      react: {
        useState: (initial) => [state.length ? state.shift() : initial, () => {}],
        useRef: (current) => ({ current }),
        useId: () => "example-nav-" + ++nextId,
        useEffect: () => {}
      }
    }
  });
  return renderToStaticMarkup(createElement(screen ? MobileAppNav : AppSidebar, {
    approvalAttention: null, memberships: [], currentArtistId: null, showTeamLink
  }));
}

test("desktop navigation and phone More reveal Advanced on an active nested route", () => {
  for (const options of [{}, { screen: "more" }]) {
    const defaultNav = renderNav("/band", options);
    assert.match(defaultNav, /href="\/band" aria-current="page"/);
    assert.match(defaultNav, /aria-expanded="false"[^>]*>[^]*?Advanced<\/button>/);
    assert.doesNotMatch(defaultNav, /href="\/operations"(?!\?)/);
    assert.doesNotMatch(defaultNav, /href="\/booking-agent"/);
    assert.match(defaultNav, /href="\/show-day"/);
    assert.match(defaultNav, /href="\/operations\?tab=music"/);
    assert.match(defaultNav, /href="\/grok-bot"/);
    assert.match(renderNav("/booking-agent", options), /href="\/booking-agent" aria-current="page"[^>]*>[^]*?Booking agent/);
    assert.equal([...defaultNav.matchAll(/href="\/help\/glossary"/g)].length, 1);

    const activeNav = renderNav("/operations/events/example", { ...options, showTeamLink: true });
    assert.match(activeNav, /aria-expanded="true"[^>]*>[^]*?Advanced<\/button>/);
    assert.match(activeNav, /href="\/operations" aria-current="page"[^>]*>[^]*?Band admin/);
    assert.match(activeNav, /href="\/prospects"[^>]*>[^]*?Find venues &amp; shows/);
    assert.match(activeNav, /href="\/team"/);
    assert.doesNotMatch(renderNav("/operations", options), /href="\/team"/);
  }
  assert.match(renderNav("/help/glossary"), /<footer[^>]*>[^]*?href="\/help\/glossary" aria-current="page"/);
});

test("Calendar and Rehearsals sit next to Band admin on desktop and in phone More", () => {
  for (const options of [{}, { screen: "more" }]) {
    assert.match(renderNav("/calendar", options), /href="\/operations"[^]*?Band admin[^]*?href="\/calendar" aria-current="page"[^]*?Calendar/);
    assert.match(renderNav("/rehearsals", options), /href="\/calendar"[^]*?Calendar[^]*?href="\/rehearsals" aria-current="page"[^]*?Rehearsals/);
  }
});

test("phone drawer keeps core Booking links together and Band profile under More", () => {
  const root = renderNav("/band", { screen: "root" });
  const booking = renderNav("/band", { screen: "booking" });
  const more = renderNav("/band", { screen: "more" });
  const rootRows = root.match(/data-testid="mobile-nav-root-rows">(.*?)<\/nav>/)[1];
  assert.equal([...rootRows.matchAll(/<(?:a|button)\b/g)].length, APP_NAV_MOBILE_ROOT_MAX_ROWS);
  assert.match(booking, /aria-label="Booking"[^]*?Booking pipeline[^]*?Weekly loop[^]*?Pitch campaigns/);
  assert.doesNotMatch(booking, /href="\/(?:prospects|booking-inbox)"/);
  assert.match(booking, /Back to main navigation/);
  assert.equal([...`${root}${booking}${more}`.matchAll(/href="\/band"/g)].length, 1);
  assert.equal([...`${root}${booking}${more}`.matchAll(/href="\/booking-loop"/g)].length, 1);
  assert.match(more, /<nav[^>]+aria-label="More"[^>]*>[^]*?<a href="\/band" aria-current="page"[^]*?Band profile[^]*?<\/nav>/);
});

test("the phone header owns a named modal navigation drawer", () => {
  const mobile = renderNav("/band", { screen: "root" });
  assert.match(mobile, /<header[^>]*>[^]*?<button[^>]+aria-label="Open navigation"[^>]+aria-haspopup="dialog"[^>]+aria-controls="example-nav-1"/);
  assert.match(mobile, /<dialog id="example-nav-1" aria-modal="true" aria-labelledby="example-nav-2"/);
  assert.match(mobile, /id="example-nav-2"[^>]*>Navigation<\/p>/);
  assert.match(mobile, /<button[^>]+aria-label="Close navigation"/);
  assert.match(sidebar, /dialogRef\.current\?\.showModal\(\)/);
  assert.match(sidebar, /onClose=\{\(\) => \{ setOpen\(false\); setNavScreen\("root"\)/);
});

test("Get started appears once in desktop navigation and once under More on mobile", () => {
  const isSetup = (item) => item.href === "/setup";
  const setupLink = { href: "/setup", label: "Get started", tier: "core" };
  assert.deepEqual(APP_NAV_LINKS.filter(isSetup), [setupLink]);

  const main = mobileNavRootRows();
  assert.ok(main.length <= APP_NAV_MOBILE_ROOT_MAX_ROWS);
  const clusters = main.filter((item) => item.kind === "cluster");
  assert.ok(clusters.some((item) => item.id === "more"));
  for (const showTeamLink of [false, true]) {
    const mobile = [...main, ...clusters.flatMap((item) => mobileNavClusterRows(item.id, showTeamLink))];
    assert.deepEqual(mobile.filter(isSetup), [setupLink]);
    assert.ok(mobileNavClusterRows("more", showTeamLink).some(isSetup));
  }
  assert.doesNotMatch(sidebar, /href="\/setup"/);
});
