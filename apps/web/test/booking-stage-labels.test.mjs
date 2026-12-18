import assert from "node:assert/strict";
import test from "node:test";
import { bookingStageLabel, bookingStageLabels, prospectStatusLabel } from "../src/lib/booking-stage-labels.ts";

test("booking stages use plain band language and keep the stored keys", () => {
  assert.deepEqual(bookingStageLabels, {
    target: "Want to play",
    outreach: "Pitched",
    conversation: "Talking",
    nurture: "Maybe later",
    offer: "Offer",
    hold: "On hold",
    confirmed: "Booked",
    closed: "Done"
  });
  assert.equal(bookingStageLabel("target"), "Want to play");
  assert.equal(bookingStageLabel("confirmed"), "Booked");
  assert.equal(bookingStageLabel("closed"), "Done");
  assert.equal(bookingStageLabel("custom_hold"), "custom hold");
  assert.equal(bookingStageLabel(""), "Not recorded");
  assert.equal(bookingStageLabel(null), "Not recorded");
});

test("prospect research statuses read as band decisions", () => {
  assert.equal(prospectStatusLabel("discovered"), "Found");
  assert.equal(prospectStatusLabel("qualified"), "Worth a pitch");
  assert.equal(prospectStatusLabel("disqualified"), "Skip");
  assert.equal(prospectStatusLabel("converted"), "In booking");
  assert.equal(prospectStatusLabel(undefined), "Not recorded");
});
