import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

test("S03 phone drawer renders clustered booking rows, not the flat 16-item list", () => {
  assert.match(sidebar, /mobileNavRootRows\(\)\.map/);
  assert.match(sidebar, /mobileNavClusterRows\(screen, Boolean\(showTeamLink\)\)/);
  assert.match(sidebar, /variant="mobile"/);
  assert.match(sidebar, /onOpenCluster/);
  assert.match(sidebar, /Back to main navigation/);
  assert.match(sidebar, /aria-haspopup="true"/);
  assert.match(sidebar, /data-testid="mobile-nav-root-rows"/);
  assert.match(sidebar, /data-testid=\{`mobile-nav-\$\{screen\}-rows`\}/);
  assert.match(sidebar, /item\.kind === "cluster"/);
  assert.match(sidebar, /APP_NAV_LINKS\.map/);
});

test("Band profile appears once in the phone drawer, inside the More navigation landmark", () => {
  let state;
  const { MobileAppNav } = loadWebModule("../src/components/app-sidebar.tsx", {
    imports: {
      "@/components/operator-session": { OperatorSession: () => null },
      "next/navigation": { usePathname: () => "/band" },
      "next/link": { default: "a" },
      react: {
        useState: () => [state.shift(), () => {}],
        useRef: (current) => ({ current }),
        useId: () => "example-nav",
        useEffect: () => {}
      }
    }
  });
  function render(screen) {
    state = [true, screen];
    return renderToStaticMarkup(MobileAppNav({ approvalAttention: null, memberships: [], currentArtistId: null }));
  }

  const root = render("root");
  const booking = render("booking");
  const more = render("more");
  const rootRows = root.match(/data-testid="mobile-nav-root-rows">(.*?)<\/nav>/)[1];
  assert.equal([...rootRows.matchAll(/<(?:a|button)\b/g)].length, APP_NAV_MOBILE_ROOT_MAX_ROWS);
  assert.equal([...(`${root}${booking}${more}`).matchAll(/href="\/booking-loop"/g)].length, 1);
  assert.match(booking, /<nav[^>]+aria-label="Booking"[^>]*>[^]*?<a href="\/booking-loop"[^>]*>[^]*?Weekly loop[^]*?<\/nav>/);
  assert.equal([...`${root}${booking}${more}`.matchAll(/href="\/band"/g)].length, 1);
  assert.match(more, /<nav[^>]+aria-label="More"[^>]*>[^]*?<a href="\/band" aria-current="page"[^]*?Band profile[^]*?<\/nav>/);
});

test("Get started appears once in desktop navigation and once under More on mobile", () => {
  const isSetup = (item) => item.href === "/setup";
  const setupLink = { href: "/setup", label: "Get started" };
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
