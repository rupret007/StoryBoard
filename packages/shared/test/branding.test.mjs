import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const DASH = /[\u2013\u2014]/;

function brandCopy() {
  return [
    shared.BRAND_NAME,
    shared.AI_MANAGER_NAME,
    shared.BRAND_DOMAIN,
    shared.BRAND_URL,
    shared.BRAND_TAGLINE,
    shared.BRAND_DESCRIPTION,
    shared.ONBOARDING_GREETING,
    ...Object.values(shared.DUDER_LABELS),
    ...Object.values(shared.LANDING_COPY),
    ...shared.RESEARCH_DOMAINS
  ];
}

test("BandDuder brand constants use the official identity", () => {
  assert.equal(shared.BRAND_NAME, "BandDuder");
  assert.equal(shared.AI_MANAGER_NAME, "Duder");
  assert.equal(shared.BRAND_DOMAIN, "bandduder.com");
  assert.equal(shared.BRAND_URL, "https://bandduder.com");
  assert.equal(shared.BRAND_TAGLINE, "Every band needs a Duder.");
  assert.equal(shared.BRAND_DESCRIPTION, "The AI band manager for working bands. Duder drafts, you decide.");
  assert.equal(shared.DUDER_LABELS.ask, "Ask Duder");
  assert.match(shared.ONBOARDING_GREETING, /I'm Duder, your AI band manager/);
  assert.equal(shared.LANDING_COPY.headline, shared.BRAND_TAGLINE);
  assert.equal(shared.LANDING_COPY.description, shared.BRAND_DESCRIPTION);
  assert.deepEqual([...shared.RESEARCH_DOMAINS], [
    "bandduder.app",
    "bandduder.ai",
    "bandduder.band",
    "banduder.com",
    "askduder.com"
  ]);
});

test("brand copy contains no em dashes or en dashes", () => {
  for (const value of brandCopy()) {
    assert.equal(typeof value, "string");
    assert.doesNotMatch(value, DASH, value);
  }
});
