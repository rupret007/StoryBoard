import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function collectFiles(dir, ext = [".ts", ".tsx"]) {
  const files = [];
  try {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) files.push(...collectFiles(full, ext));
      else if (ext.some((e) => full.endsWith(e))) files.push(full);
    }
  } catch {
    /* dir might not exist yet */
  }
  return files;
}

const publicDir = join(root, "src", "app", "(public)");
const landingDir = join(root, "src", "components", "landing");

const publicFiles = [...collectFiles(publicDir), ...collectFiles(landingDir)];

test("public route group has at least one file to test", () => {
  assert.ok(publicFiles.length > 0, "expected files in (public)/ or components/landing/");
});

test("public pages do not import api-server or serverApiFetch", () => {
  for (const file of publicFiles) {
    const content = readFileSync(file, "utf8");
    const rel = file.replace(root + "/", "");
    assert.doesNotMatch(
      content,
      /api-server|serverApiFetch/,
      `${rel} must not import api-server or serverApiFetch`
    );
  }
});

test("public pages do not contain Stalemate, Rad Dad, or Grok Bot", () => {
  const forbidden = /Stalemate|Rad Dad|Grok Bot/i;
  for (const file of publicFiles) {
    const content = readFileSync(file, "utf8");
    const rel = file.replace(root + "/", "");
    assert.doesNotMatch(content, forbidden, `${rel} must not mention Stalemate, Rad Dad, or Grok Bot`);
  }
});

test("public pages do not mention 'all in one' or 'all-in-one'", () => {
  const pattern = /all[- ]in[- ]one/i;
  for (const file of publicFiles) {
    const content = readFileSync(file, "utf8");
    const rel = file.replace(root + "/", "");
    assert.doesNotMatch(content, pattern, `${rel} must not use "all in one" or "all-in-one"`);
  }
});

// Connection and live mode checks do not prove general availability.
// Name a platform here only after it is live; see docs/google-oauth-verification-checklist.md.
const LIVE_PUBLIC_PLATFORMS = [];

test("public pages do not name social or mail platforms that are not live", () => {
  const platforms = ["Facebook", "Instagram", "TikTok", "YouTube", "Metricool", "Gmail"].filter((name) => !LIVE_PUBLIC_PLATFORMS.includes(name));
  const pattern = new RegExp(`\\b(${platforms.join("|")})\\b`, "i");
  assert.ok(
    publicFiles.some((file) => file.endsWith("automation-dial-showcase.tsx")),
    "landing automation showcase must stay in the public leakage scan"
  );
  for (const file of publicFiles) {
    const content = readFileSync(file, "utf8");
    const rel = file.replace(root + "/", "");
    assert.doesNotMatch(content, pattern, `${rel} must not name a platform before it is live`);
  }
});

test("the public landing page keeps the waitlist active", () => {
  const landing = readFileSync(join(publicDir, "page.tsx"), "utf8");
  assert.match(landing, /<WaitlistInlineForm \/>/);
});

test("public automation examples distinguish simulations and approval from publication", () => {
  const landing = readFileSync(join(publicDir, "page.tsx"), "utf8");
  const read = name => readFileSync(join(root, "src/components/landing", name + ".tsx"), "utf8");
  const dial = read("automation-dial-showcase");
  for (const copy of [landing, dial, read("pricing-section"), read("faq")]) {
    assert.match(copy, /booking email and social comment replies (?:are|stay) simulated/i);
    assert.doesNotMatch(copy, /pilot/i);
    assert.match(copy, /connected account/i);
    assert.match(copy, /live publishing (?:enabled|is enabled)/i);
    assert.doesNotMatch(copy, /one tap from you sends|tap approve, and it posts|posted inside your rules|dial any channel up|routine work goes out/i);
  }
  assert.doesNotMatch(read("feature-stories"), /pilot/i);
  assert.match(dial, /booking agent can create, confirm or release holds/i);
  assert.match(dial, /nothing here sends or publishes/i);
  for (const copy of [dial, read("faq")]) {
    assert.match(copy, /check each account in Social/i);
    assert.doesNotMatch(copy, /check the receipt/i);
  }
});

test("Auto preview explains a hold instead of implying all posts await review", () => {
  const landing = readFileSync(join(publicDir, "page.tsx"), "utf8");
  assert.match(landing, /channel: "Social posts", level: "Auto within rules", note: "Daily limit reached/i);
  assert.doesNotMatch(landing, /posts ready for review/i);
});

test("Terms and Privacy explain the same default, standing approval and connection requirements", () => {
  for (const page of ["terms", "privacy"]) {
    const content = readFileSync(join(publicDir, page, "page.tsx"), "utf8");
    assert.doesNotMatch(content, /does not auto-send or auto-post|Drafts stay drafts until a person/i);
    assert.match(content, /<SocialPublishingNotice \/>/);
  }
  const notice = readFileSync(join(landingDir, "social-publishing-notice.tsx"), "utf8");
  assert.match(notice, /Approve first is the default/);
  assert.match(notice, /band owner enables Auto within rules/i);
  assert.match(notice, /without another approval/i);
  assert.match(notice, /connected account/i);
  assert.match(notice, /live publishing/i);
});
