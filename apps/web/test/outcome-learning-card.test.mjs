import assert from "node:assert/strict";
import test from "node:test";
import { bookingCopyLintViolations, learnOutcomes } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function load(respond) {
  let component;
  const effects = [];
  const requests = [];
  const { OutcomeLearningCard } = loadWebModule("../src/app/(app)/booking-campaigns/outcome-learning-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "@storyboard/shared": {},
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push([scope, path, init?.method ?? "GET"]); return respond(); } },
      react: { useState: (initial) => component.useState(initial), useEffect: (effect) => effects.push(effect) }
    }
  });
  component = mountComponent(OutcomeLearningCard);
  return { component, effects, requests };
}
const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const flush = () => new Promise(setImmediate);
const pitch = (patch) => ({ templateKey: "t1", templateLabel: 'Subject "Hello"', venueType: "venue, under 150", sendWeekday: 2, sendHour: 10, replied: false, booked: false, ...patch });

test("shows the summary, the guards, and each group's plain reason; reads only", async () => {
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => pitch({ replied: i < 18, booked: i < 9 })),
    ...Array.from({ length: 60 }, (_, i) => pitch({ venueType: "venue, over 500", replied: i < 6, booked: i < 1 })),
    ...Array.from({ length: 3 }, () => pitch({ venueType: "festival" }))
  ];
  const { component, effects, requests } = load(async () => ({ ...learnOutcomes(rows), timezone: "America/Chicago", truncated: false }));
  const props = { artistId: "test-band" };
  assert.match(text(component.render(props)), /Loading pitch results/);
  effects.forEach((effect) => effect());
  await flush();
  const tree = component.render(props);
  const words = text(tree);
  assert.deepEqual(requests, [["test-band", "/outcome-learning", "GET"]]);
  assert.match(words, /93 pitches:/);
  assert.match(words, /needs 10 pitches before a rate is shown, and 20 before it is called better or worse/);
  assert.match(words, /venue, under 150: 30 pitches, 60% replied and 30% booked; replies clearly above your overall/);
  assert.match(words, /festival: 3 pitches, too few to say \(needs 10\)\./);
  assert.match(words, /Nothing here sends or schedules anything\./);
  assert.equal(elements(tree).filter(({ type }) => type === "button" || type === "form").length, 0);
  assert.deepEqual(bookingCopyLintViolations(words), []);
});

test("a row with replies clearly above but bookings clearly below is not painted green", async () => {
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => pitch({ replied: i < 18, booked: false })),
    ...Array.from({ length: 60 }, (_, i) => pitch({ venueType: "venue, over 500", replied: i < 6, booked: i < 9 }))
  ];
  const learning = learnOutcomes(rows);
  const mixed = learning.groups.find((row) => row.dimension === "venue_type" && row.key === "venue, under 150");
  assert.deepEqual([mixed.reply.vsOverall, mixed.booking.vsOverall], ["above", "below"]);
  const { component, effects } = load(async () => ({ ...learning, timezone: "America/Chicago", truncated: false }));
  component.render({ artistId: "test-band" });
  effects.forEach((effect) => effect());
  await flush();
  const row = elements(component.render({ artistId: "test-band" }))
    .find(({ props }) => props?.["data-testid"] === "outcome-group" && String(props.children).startsWith("venue, under 150:"));
  assert.ok(row, "the mixed row renders");
  assert.equal(row.props.className.includes("emerald"), false, "mixed results are not shown as good");
  assert.equal(row.props.className.includes("amber"), false, "or as bad");
});

test("a failed load says so", async () => {
  const { component, effects } = load(async () => { throw new Error("nope"); });
  component.render({ artistId: "test-band" });
  effects.forEach((effect) => effect());
  await flush();
  assert.match(text(component.render({ artistId: "test-band" })), /could not be loaded/);
});
