import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readSource = (file) => readFileSync(join(root, "src", file), "utf8");

function hexChannel(value) {
  const n = value / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([red, green, blue]) {
  return 0.2126 * hexChannel(red) + 0.7152 * hexChannel(green) + 0.0722 * hexChannel(blue);
}

function contrastRatio(a, b) {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  const [hi, lo] = first > second ? [first, second] : [second, first];
  return (hi + 0.05) / (lo + 0.05);
}

function cssToken(css, name) {
  const match = css.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6}|rgba\\([^)]+\\));`, "i"));
  assert.ok(match, `${name} must be a color in globals.css`);
  return match[1].startsWith("#")
    ? match[1].slice(1).match(/../g).map((pair) => parseInt(pair, 16))
    : match[1].slice(5, -1).split(",").map(Number);
}

function composite([red, green, blue, alpha], background) {
  return [red, green, blue].map((value, index) => value * alpha + background[index] * (1 - alpha));
}

test("text, focus outlines and control borders meet WCAG contrast on their design surfaces", () => {
  const css = readSource("app/globals.css");
  const color = (name) => cssToken(css, name);
  const check = (foreground, name, background, minimum) => {
    const ratio = contrastRatio(color(foreground), background);
    assert.ok(ratio >= minimum, `${foreground} against ${name} is ${ratio.toFixed(2)}:1 (minimum ${minimum}:1)`);
  };

  const text = ["--text-primary", "--text-secondary", "--text-muted", "--accent", "--accent-hover"];
  const surfaces = ["--canvas", "--surface-0", "--surface-subtle", "--surface-1", "--surface-2", "--surface-3"];
  for (const surface of surfaces) {
    for (const token of [...text, "--success", "--warning", "--danger", "--secondary"]) {
      check(token, surface, color(surface), 4.5);
    }
    check("--control-border", surface, color(surface), 3);
    check("--accent", surface, color(surface), 3);
  }

  // Bound the contrast on tinted cards over the page gradients by applying each tint at full token opacity.
  const canvas = composite(color("--accent-glow"), composite(color("--secondary-muted"), color("--canvas")));
  const tinted = composite(color("--accent-muted"), canvas);
  for (const token of text) check(token, "tinted canvas", tinted, 4.5);
  check("--accent", "tinted canvas", tinted, 3);
  check("--control-border", "tinted canvas", tinted, 3);
  check("--on-accent", "--accent", color("--accent"), 4.5);
  check("--on-accent", "--accent-hover", color("--accent-hover"), 4.5);

  for (const control of ["sb-input", "sb-select", "sb-btn-secondary"]) {
    assert.match(css, new RegExp(`\\.${control} \\{[^}]*border-color: var\\(--control-border\\)`));
  }
  assert.match(css, /:focus-visible\s*\{[^}]*outline: 2px solid var\(--accent\)/);
  assert.doesNotMatch(css, /outline-none|outline:\s*(?:none|0)\b/);
});

test("app layout skips the desktop and mobile navigation and supplies a focusable main landmark", () => {
  const layout = readSource("app/(app)/layout.tsx");
  const shell = readSource("components/app-shell.tsx");
  const sidebar = readSource("components/app-sidebar.tsx");
  assert.match(layout, /<AppShell\b[^]*?\{children\}[^]*?<\/AppShell>/);
  assert.match(shell, /<div className="flex min-h-screen">\s*<a[\s\S]*?href="#main"[\s\S]*?>[\s\S]*?Skip to content/);
  assert.match(shell, /<main id="main" tabIndex=\{-1\}[^]*?\{children\}[^]*?<\/main>/);
  assert.match(shell, /focus:min-h-11/);
  const skipIndex = shell.indexOf("Skip to content");
  const sidebarIndex = shell.indexOf("<AppSidebar");
  const mobileIndex = shell.indexOf("<MobileAppNav");
  const mainIndex = shell.indexOf('<main id="main"');
  assert.ok(skipIndex !== -1 && sidebarIndex !== -1 && skipIndex < sidebarIndex);
  assert.ok(mobileIndex > skipIndex && mainIndex > mobileIndex);
  // One page banner only (the mobile header); the desktop sidebar must not add a second, nested one.
  assert.equal((sidebar.match(/<header\b/g) ?? []).length, 1);
  assert.doesNotMatch(sidebar, /role="banner"/);
  assert.match(sidebar, /<nav[^>]*aria-label="Main"/);
  assert.match(readSource("components/sign-in-gate.tsx"), /<main\b[^]*?<h1[^>]*>\s*Sign in to BandDuder/);
});

test("S07 Sign out is a min-h-11 target and approval labels stay at 11px", () => {
  const session = readFileSync(join(root, "src/components/operator-session.tsx"), "utf8");
  assert.match(session, /min-h-11[\s\S]{0,240}Sign out/);

  const sidebar = readFileSync(join(root, "src/components/app-sidebar.tsx"), "utf8");
  assert.match(sidebar, /<dt className="text-\[11px\]/);
  assert.doesNotMatch(sidebar, /<dt className="text-\[9px\]/);
  assert.match(
    sidebar,
    /text-\[11px\] font-semibold uppercase tracking-wider text-\[var\(--text-muted\)\]">Approvals</
  );

  const googleBtn = readFileSync(join(root, "src/components/google-sign-in-button.tsx"), "utf8");
  assert.match(googleBtn, /min-h-11[\s\S]{0,280}Continue with Google/);

  const onboarding = readFileSync(join(root, "src/components/onboarding-gate.tsx"), "utf8");
  assert.match(onboarding, /min-h-11[\s\S]{0,280}Create workspace/);

  const invite = readFileSync(join(root, "src/app/(standalone)/onboarding/invite-client.tsx"), "utf8");
  assert.match(invite, /min-h-11 w-full[\s\S]{0,240}\{busy \? "Joining…" : joinLabel\}/);
});
