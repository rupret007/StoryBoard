import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations, whatsWorking } from "@storyboard/shared";
import { elements, loadWebModule } from "./component-harness.mjs";

const { WhatsWorkingCard } = loadWebModule("../src/app/(app)/dashboard/whats-working-card.tsx", {
  imports: {
    "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
    "@storyboard/shared": {}
  }
});

/** Render nested function components so the whole tree can be read. */
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object") return node;
  if (typeof node.type === "function") return expand(node.type(node.props));
  const children = node.props?.children;
  return children === undefined ? node : { ...node, props: { ...node.props, children: expand(children) } };
}
const render = (props) => expand(WhatsWorkingCard(props));
const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const pitch = (patch) => ({ venueType: "venue, under 150", sendWeekday: 2, sendHour: 10, replied: false, held: false, booked: false, ...patch });
const view = (rows, patch = {}) => ({ ...whatsWorking(rows), artistId: "test-band", timezone: "America/Chicago", generatedAt: "2026-12-13T12:00:00.000Z", truncated: false, ...patch });

const populated = [
  ...Array.from({ length: 30 }, (_, i) => pitch({ replied: i < 18, held: i < 12, booked: i < 9 })),
  ...Array.from({ length: 60 }, (_, i) => pitch({ venueType: "venue, over 500", replied: i < 6, held: i < 2, booked: i < 1, sendWeekday: 5, sendHour: 19 })),
  ...Array.from({ length: 4 }, () => pitch({ venueType: "festival", replied: true, held: true, booked: true }))
];

test("populated: each venue type shows counts, a 95% range, and a standout only when it is clear", () => {
  const snapshot = view(populated);
  const tree = render({ snapshot, loadError: false });
  const words = text(tree);
  assert.match(words, /What's working/);
  assert.match(words, /94 pitches so far\. Pitches that became a show: 14 of 94, 15% \(likely 9% to 23%\)\./);
  for (const heading of ["All pitches · 94 pitches", "venue, over 500 · 60 pitches", "venue, under 150 · 30 pitches", "festival · 4 pitches"]) assert.ok(words.includes(heading), heading);
  assert.ok(words.indexOf("All pitches · 94 pitches") < words.indexOf("venue, over 500"), "the baseline comes first");
  for (const step of snapshot.overall.steps) assert.ok(words.includes(step.value), `baseline ${step.value}`);
  for (const group of snapshot.byVenueType) {
    for (const step of [...group.steps, group.pitchToShow]) assert.ok(words.includes(step.value), step.value);
  }
  assert.match(words, /18 of 30, 60% \(likely \d+% to \d+%\)/);
  assert.match(words, /Not enough data yet \(4 so far, needs 10\)/, "the small festival bucket makes no claim");
  const groups = elements(tree).filter(({ props }) => props?.["data-testid"] === "whats-working-group");
  const badgeText = (group) => elements(group).filter(({ props }) => props?.variant).map(({ props }) => `${props.variant}:${props.children}`);
  assert.deepEqual(groups.map(badgeText), [[], ["warning:Below your other pitches"], ["success:Better than your other pitches"], []]);
  assert.match(words, /Sent on Friday: got a reply/);
  assert.match(words, /Times are read in America\/Chicago\./);
  assert.match(words, /95% range/);
  assert.deepEqual(bookingCopyLintViolations(words), []);
});

test("the card is read-only: no buttons, forms, links or handlers, and its only control is a 44px disclosure", () => {
  const tree = render({ snapshot: view(populated), loadError: false });
  const all = elements(tree);
  assert.equal(all.filter(({ type }) => ["button", "form", "a", "input", "select"].includes(type)).length, 0);
  assert.equal(all.some(({ props }) => props && Object.keys(props).some((key) => key === "href" || /^on[A-Z]/.test(key))), false);
  const summaries = all.filter(({ type }) => type === "summary");
  assert.equal(summaries.length, 1);
  assert.match(summaries[0].props.className, /\bmin-h-11\b/);
  const words = text(tree);
  assert.equal(/\b(?:send|pitch|email|post|draft|schedule)\s+(?:it|them|now|this|these|to|more|again)\b/i.test(words), false);
  assert.match(words, /nothing here sends or drafts anything/);
});

test("thin data: says Not enough data yet and shows no rate, range or venue list", () => {
  const tree = render({ snapshot: view(Array.from({ length: 6 }, () => pitch({ replied: true, booked: true }))), loadError: false });
  const words = text(tree);
  assert.match(words, /Not enough data yet: 6 pitches sent so far\. A rate shows after 10\./);
  assert.equal(elements(tree).some(({ props }) => props?.["data-testid"] === "whats-working-venue-types"), false);
  assert.equal(/\d+%(?! range)/.test(words), false, "no rate is shown");
  assert.equal(/likely/i.test(words.replace(/"Likely" is a 95% range/, "")), false, "no range is shown");
});

test("a failed or mismatched load says so instead of showing an empty or wrong band", () => {
  const words = text(render({ snapshot: null, loadError: true }));
  assert.match(words, /could not be loaded/);
  assert.match(words, /a missing card does not mean nothing is working/);
  assert.equal(/Not enough data yet/.test(words), false, "an error is not a thin band");
});

test("the dashboard reads What's working for the active band only and checks the answer's band", () => {
  const page = readFileSync(new URL("../src/app/(app)/dashboard/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const whatsWorkingBand = today\?\.scope\?\.activeArtistId \?\? today\?\.artistId \?\? null;/);
  assert.match(page, /serverApiFetch<WhatsWorkingView>\("\/manager\/today\/whats-working", \{ cache: "no-store", artistId: whatsWorkingBand \}\)/);
  assert.match(page, /snapshot\?\.artistId === whatsWorkingBand \? snapshot : null/);
  assert.match(page, /<WhatsWorkingCard snapshot=\{whatsWorking\} loadError=\{whatsWorkingLoadError\} \/>/);
});
