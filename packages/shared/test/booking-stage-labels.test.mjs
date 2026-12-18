import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const shared = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../dist/index.js")).href);

test("booking stages use plain band language and keep the stored keys", () => {
  assert.deepEqual(shared.bookingStageLabels, {
    target: "Want to play",
    outreach: "Pitched",
    conversation: "Talking",
    nurture: "Maybe later",
    offer: "Offer",
    hold: "On hold",
    confirmed: "Booked",
    closed: "Done"
  });
  assert.equal(shared.bookingStageLabel("target"), "Want to play");
  assert.equal(shared.bookingStageLabel("outreach"), "Pitched");
  assert.equal(shared.bookingStageLabel("hold"), "On hold");
  assert.equal(shared.bookingStageLabel("confirmed"), "Booked");
  assert.equal(shared.bookingStageLabel("closed"), "Done");
  assert.equal(shared.bookingStageLabel("custom_hold"), "custom hold");
  assert.equal(shared.bookingStageLabel(""), "Not recorded");
  assert.equal(shared.bookingStageLabel(null), "Not recorded");
});

test("prospect research statuses read as band decisions", () => {
  assert.equal(shared.prospectStatusLabel("discovered"), "Found");
  assert.equal(shared.prospectStatusLabel("qualified"), "Worth a pitch");
  assert.equal(shared.prospectStatusLabel("disqualified"), "Skip");
  assert.equal(shared.prospectStatusLabel("converted"), "In booking");
  assert.equal(shared.prospectStatusLabel(undefined), "Not recorded");
});

test("Ask Manager pipeline health uses the shared stage labels", () => {
  const pipeline = shared.presentCommandResult({
    intent: "booking_pipeline_health",
    result: { stageCounts: { outreach: 3, hold: 1, confirmed: 2 }, total: 6 }
  });
  assert.equal(pipeline.answer, "Booking pipeline (6): Pitched 3, On hold 1, Booked 2.");
  assert.doesNotMatch(pipeline.answer, /\boutreach\b|\bconfirmed\b|(?:^|[,:] )hold 1\b/);
});
