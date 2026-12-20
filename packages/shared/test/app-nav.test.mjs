import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(dir, "../../..");
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

function hexChannel(value) {
  const n = value / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex) {
  const n = hex.replace("#", "");
  return (
    0.2126 * hexChannel(parseInt(n.slice(0, 2), 16)) +
    0.7152 * hexChannel(parseInt(n.slice(2, 4), 16)) +
    0.0722 * hexChannel(parseInt(n.slice(4, 6), 16))
  );
}

function contrastRatio(a, b) {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  const [hi, lo] = first > second ? [first, second] : [second, first];
  return (hi + 0.05) / (lo + 0.05);
}

function cssToken(css, name) {
  const match = css.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  assert.ok(match, `${name} must be a hex color in globals.css`);
  return match[1];
}

test("S03 missing approval counts are a word or number, never a mystery mark", () => {
  assert.equal(shared.approvalCountBadgeText(null), "Approvals");
  assert.equal(shared.approvalCountBadgeText(undefined), "Approvals");
  assert.equal(shared.approvalCountBadgeText({}), "Approvals");
  assert.equal(shared.approvalCountBadgeText({ attentionTotal: Number.NaN }), "Approvals");
  assert.equal(shared.approvalCountBadgeText({ attentionTotal: Number.POSITIVE_INFINITY }), "Approvals");
  assert.equal(shared.approvalCountBadgeText({ attentionTotal: 0 }), "0");
  assert.equal(shared.approvalCountBadgeText({ attentionTotal: 3 }), "3");
  for (const counts of [null, undefined, {}, { attentionTotal: Number.NaN }, { attentionTotal: 0 }, { attentionTotal: 12 }]) {
    const text = shared.approvalCountBadgeText(counts);
    assert.notEqual(text, "?");
    assert.match(text, /^(Approvals|\d+)$/);
  }
});

test("navigation has one labeled, tiered entry per href and five plain-English top-level destinations", () => {
  const { APP_NAV_LINKS, APP_NAV_LABELS, APP_NAV_POLICY_VERSION } = shared;
  assert.equal(APP_NAV_POLICY_VERSION, "app_nav_v3");
  assert.equal(new Set(APP_NAV_LINKS.map(({ href }) => href)).size, APP_NAV_LINKS.length);
  assert.deepEqual(
    APP_NAV_LINKS.filter(({ tier }) => tier === "core").map(({ href }) => href),
    ["/dashboard", "/operations", "/show-day", "/calendar", "/rehearsals", "/operations?tab=music", "/booking", "/booking-loop", "/booking-campaigns", "/approvals"]
  );
  for (const { href, label, tier } of APP_NAV_LINKS) {
    assert.ok(tier === "core" || tier === "advanced", href);
    assert.ok(label.trim(), href);
  }
  for (const href of ["/setup", "/band", "/manager", "/grok-bot", "/venues", "/contacts", "/network", "/fans", "/prospects", "/market-sprints", "/booking-inbox", "/booking-agent", "/tasks", "/social", "/summary", "/notifications", "/activity", "/team", "/help/glossary"]) {
    assert.ok(APP_NAV_LINKS.some((link) => link.href === href && link.tier === "advanced"), href);
  }
  const labels = Object.fromEntries(APP_NAV_LINKS.map(({ href, label }) => [href, label]));
  for (const [href, label] of Object.entries(APP_NAV_LABELS)) assert.equal(labels[href], label);
  assert.equal(labels["/dashboard"], "Home");
  assert.equal(labels["/operations"], "Shows");
  assert.equal(labels["/booking"], "Booking");
  assert.equal(labels["/approvals"], "Approvals");
  assert.equal(labels["/prospects"], "Find venues & shows");
  assert.equal(labels["/market-sprints"], "Local booking pushes");
  assert.equal(labels["/booking-inbox"], "Booking replies");
  assert.equal(labels["/booking-campaigns"], "Pitch campaigns");
});

test("desktop and phone navigation share Home, Shows, Booking, Approvals, and More", () => {
  const root = shared.mobileNavRootRows();
  assert.equal(root.length, 5);
  assert.ok(root.length <= shared.APP_NAV_MOBILE_ROOT_MAX_ROWS);
  assert.deepEqual(
    root.map((item) => item.label),
    ["Home", "Shows", "Booking", "Approvals", "More"]
  );
  const primaryLinks = root.filter((item) => item.kind === "link");
  const shows = shared.mobileNavClusterRows("shows");
  const booking = shared.mobileNavClusterRows("booking");
  assert.deepEqual(shows.map((item) => item.label), ["Shows", "Show day", "Calendar", "Rehearsals", "Setlists"]);
  assert.deepEqual(booking.map((item) => item.label), ["Booking", "Weekly loop", "Pitch campaigns"]);
  assert.ok([...primaryLinks, ...shows, ...booking].every(({ tier }) => tier === "core"));
  for (const showTeamLink of [false, true]) {
    const more = shared.mobileNavClusterRows("more", showTeamLink);
    const mobile = [...primaryLinks, ...shows, ...booking, ...more];
    const expected = shared.APP_NAV_LINKS.filter(({ href }) => showTeamLink || href !== "/team");
    assert.deepEqual(mobile.map(({ href }) => href).sort(), expected.map(({ href }) => href).sort());
    assert.ok(mobile.every(({ href, label }) => label === expected.find((item) => item.href === href)?.label));
    assert.equal(more[0]?.href, "/social");
    assert.ok(more.some(({ href }) => href === "/help/glossary"));
    assert.ok(more.every(({ tier }) => tier === "advanced"));
  }
  assert.equal(shared.mobileNavClusterActive("shows", "/calendar"), true);
  assert.equal(shared.mobileNavClusterActive("shows", "/operations/events/example"), true);
  assert.equal(shared.mobileNavClusterActive("booking", "/booking-campaigns"), true);
  assert.equal(shared.mobileNavClusterActive("booking", "/booking-inbox"), false);
  assert.equal(shared.mobileNavClusterActive("more", "/operations/events/example"), false);
  assert.equal(shared.mobileNavClusterActive("more", "/band"), true);
  assert.equal(shared.mobileNavClusterActive("more", "/team"), false);
  assert.equal(shared.mobileNavClusterActive("more", "/team", true), true);
  assert.equal(shared.navPathActive("/show-day", "/show-day"), true);
  assert.equal(shared.navPathActive("/operations?tab=music", "/operations", "tab=music"), true);
  assert.equal(shared.navPathActive("/operations?tab=music", "/operations", ""), false);
  assert.equal(shared.navPathActive("/operations", "/operations", "?tab=music"), false);
  assert.equal(shared.navPathActive("/operations", "/operations"), true);
  assert.equal(shared.navPathActive("/grok-bot", "/grok-bot"), true);
  assert.ok(shared.mobileNavClusterRows("shows").some((item) => item.href === "/show-day" && item.label === "Show day"));
  assert.ok(shared.mobileNavClusterRows("shows").some((item) => item.href === "/operations?tab=music" && item.label === "Setlists"));
  assert.ok(shared.mobileNavClusterRows("more").some((item) => item.href === "/grok-bot" && item.label === "Grok Bot"));
});

test("S07 muted text at 14px or smaller meets 4.5:1 on app surfaces", () => {
  const css = readFileSync(join(repoRoot, "apps/web/src/app/globals.css"), "utf8");
  const muted = cssToken(css, "--text-muted");
  assert.notEqual(muted.toLowerCase(), "#64748b", "legacy muted #64748b is ~4.1:1 on canvas");
  for (const surface of ["--canvas", "--surface-0", "--surface-subtle", "--surface-1", "--surface-2", "--surface-3"]) {
    const background = cssToken(css, surface);
    assert.ok(
      contrastRatio(muted, background) >= 4.5,
      `${muted} on ${surface} ${background} is ${contrastRatio(muted, background).toFixed(2)}:1`
    );
  }
});

test("S07 skip link, sign-out tap target, and approval dt size stay pinned", () => {
  const shell = readFileSync(join(repoRoot, "apps/web/src/components/app-shell.tsx"), "utf8");
  assert.match(shell, /<div className="flex min-h-screen">\s*<a[\s\S]*?Skip to content[\s\S]*?<AppSidebar/);
  assert.match(shell, /href="#main"/);
  assert.match(shell, /<main id="main"/);
  assert.match(shell, /focus:min-h-11/);

  const session = readFileSync(join(repoRoot, "apps/web/src/components/operator-session.tsx"), "utf8");
  assert.match(session, /min-h-11[\s\S]{0,240}Sign out/);

  const sidebar = readFileSync(join(repoRoot, "apps/web/src/components/app-sidebar.tsx"), "utf8");
  assert.match(sidebar, /<dt className="text-\[11px\]/);
  assert.doesNotMatch(sidebar, /<dt className="text-\[9px\]/);
  assert.match(
    sidebar,
    /text-\[11px\] font-semibold uppercase tracking-wider text-\[var\(--text-muted\)\]">Approvals</
  );
  assert.doesNotMatch(sidebar, /\?\? ["']\?["']/);
  assert.match(sidebar, /approvalCountBadgeText/);

  const signIn = readFileSync(join(repoRoot, "apps/web/src/components/sign-in-gate.tsx"), "utf8");
  assert.match(signIn, /GoogleSignInButton/);
  const googleBtn = readFileSync(join(repoRoot, "apps/web/src/components/google-sign-in-button.tsx"), "utf8");
  assert.match(googleBtn, /min-h-11[\s\S]*Continue with Google/);

  const onboarding = readFileSync(join(repoRoot, "apps/web/src/components/onboarding-gate.tsx"), "utf8");
  assert.match(onboarding, /Create workspace/);
  assert.match(onboarding, /min-h-11/);

  const invite = readFileSync(join(repoRoot, "apps/web/src/app/(standalone)/onboarding/invite-client.tsx"), "utf8");
  assert.match(invite, /Join band/);
  assert.match(invite, /min-h-11 w-full/);
});

test("S08 globals.css defines sb-kicker and surface-subtle between surface-0 and surface-1", () => {
  const css = readFileSync(join(repoRoot, "apps/web/src/app/globals.css"), "utf8");
  const surface0 = cssToken(css, "--surface-0");
  const subtle = cssToken(css, "--surface-subtle");
  const surface1 = cssToken(css, "--surface-1");
  const order = css.match(/--surface-0:[\s\S]*?--surface-subtle:[\s\S]*?--surface-1:/);
  assert.ok(order, "--surface-subtle must be declared between --surface-0 and --surface-1");
  assert.ok(relativeLuminance(surface0) < relativeLuminance(subtle));
  assert.ok(relativeLuminance(subtle) < relativeLuminance(surface1));

  const kicker = css.match(/\.sb-kicker\s*\{([\s\S]*?)\}/);
  assert.ok(kicker, ".sb-kicker must exist");
  assert.match(kicker[1], /11px/);
  assert.match(kicker[1], /uppercase/);
  assert.match(kicker[1], /var\(--accent\)/);
});
