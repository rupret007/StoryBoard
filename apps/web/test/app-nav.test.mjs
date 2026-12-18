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

test("desktop and phone navigation use the same five plain-English items", () => {
  const desktop = renderNav("/band");
  assert.match(desktop, /href="\/dashboard"[^>]*>[^]*?Home/);
  assert.match(desktop, /aria-expanded="true"[^>]*>[^]*?More/);
  assert.match(desktop, /href="\/band" aria-current="page"/);
  assert.match(desktop, /aria-expanded="false"[^>]*>[^]*?Shows/);
  assert.match(desktop, /aria-expanded="false"[^>]*>[^]*?Booking/);
  assert.doesNotMatch(desktop, /Advanced/);
  assert.equal([...desktop.matchAll(/href="\/help\/glossary"/g)].length, 1);

  const shows = renderNav("/operations/events/example", { showTeamLink: true });
  assert.match(shows, /aria-expanded="true"[^>]*>[^]*?Shows/);
  assert.match(shows, /href="\/operations" aria-current="page"[^>]*>[^]*?Shows/);
  assert.doesNotMatch(shows, /href="\/team"/);
  assert.match(renderNav("/team", { showTeamLink: true }), /href="\/team" aria-current="page"/);
  assert.doesNotMatch(renderNav("/operations"), /href="\/team"/);
  assert.match(renderNav("/booking-agent"), /href="\/booking-agent" aria-current="page"[^>]*>[^]*?Booking agent/);
  assert.match(renderNav("/help/glossary"), /<footer[^>]*>[^]*?href="\/help\/glossary" aria-current="page"/);

  const root = renderNav("/band", { screen: "root" });
  const rootRows = root.match(/data-testid="mobile-nav-root-rows">(.*?)<\/nav>/)[1];
  assert.equal([...rootRows.matchAll(/<(?:a|button)\b/g)].length, APP_NAV_MOBILE_ROOT_MAX_ROWS);
  assert.match(rootRows, /Home/);
  assert.match(rootRows, /Shows/);
  assert.match(rootRows, /Booking/);
  assert.match(rootRows, /Approvals/);
  assert.match(rootRows, /More/);
});

test("Shows keeps Calendar and Rehearsals together on desktop and on the phone", () => {
  for (const options of [{}, { screen: "shows" }]) {
    assert.match(renderNav("/calendar", options), /href="\/operations"[^]*?Shows[^]*?href="\/calendar" aria-current="page"[^]*?Calendar/);
    assert.match(renderNav("/rehearsals", options), /href="\/calendar"[^]*?Calendar[^]*?href="\/rehearsals" aria-current="page"[^]*?Rehearsals/);
  }
});

test("phone drawer keeps Booking together and Band profile under More", () => {
  const root = renderNav("/band", { screen: "root" });
  const booking = renderNav("/band", { screen: "booking" });
  const more = renderNav("/band", { screen: "more" });
  assert.match(booking, /aria-label="Booking"[^]*?href="\/booking"[^]*?Booking[^]*?Weekly loop[^]*?Pitch campaigns/);
  assert.doesNotMatch(booking, /href="\/(?:prospects|booking-inbox)"/);
  assert.match(booking, /Back to main navigation/);
  assert.equal([...`${root}${booking}${more}`.matchAll(/href="\/band"/g)].length, 1);
  assert.equal([...`${root}${booking}${more}`.matchAll(/href="\/booking-loop"/g)].length, 1);
  assert.match(more, /<nav[^>]+aria-label="More"[^>]*>[^]*?<a href="\/band" aria-current="page"[^]*?Band profile[^]*?<\/nav>/);
  assert.doesNotMatch(more, /Advanced/);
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
  const setupLink = { href: "/setup", label: "Get started", tier: "advanced" };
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
