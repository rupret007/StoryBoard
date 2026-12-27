import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { deterministicManagerChat, managerQuestionNeedsRecordedDeskAnswer } = require("../dist/manager/manager-intelligence.js");
const { managerQuestionAsksWhoIsAvailable, managerQuestionNeedsRecordedLineupAnswer } = require("../dist/manager/manager-lineup-guidance.js");

const now = new Date("2030-10-01T18:00:00Z");
const band = {
  artist: { id: "test-band", name: "Test Band" }, profile: null,
  members: [], goals: [], initiatives: [], tasks: [], projects: [],
  opportunities: [{ id: "op", title: "Example Hall", stage: "hold", targetDate: null }],
  events: [{ id: "e", type: "gig", title: "Saturday", status: "confirmed", startsAt: new Date("2030-10-03T00:00:00Z"), timezone: "America/Chicago", participants: [] }],
  deals: [], invoices: [], decisions: [], approvals: [], bookingReplies: [], campaignRecipients: [],
  prospects: [], settlements: [], goalMeasurements: [], recommendationHistory: [], songs: [], setlists: []
};
const sendsToManagerForALineup = /lineup in Manager|performers in Manager|add (?:the|your) lineup|add performers|add the real performers/i;

test("packaging a venue for a band with nobody recorded points at Band profile", () => {
  const answer = deterministicManagerChat(band, "Package Example Hall", now).answer;
  assert.doesNotMatch(answer, sendsToManagerForALineup);
  assert.match(answer, /Open Band profile and add each person who plays/);
});

test("asking Manager who is available on a band with nobody recorded points at Band profile", () => {
  for (const question of ["Who is available?", "Who is in the lineup?", "Who has not responded?"]) {
    const result = deterministicManagerChat(band, question, now);
    assert.doesNotMatch(result.answer, sendsToManagerForALineup, question);
    assert.match(result.answer, /Open Band profile and add each person who plays/, question);
    assert.equal(result.recommendation, null, question);
  }
  // These answers come from records, so a provider must never be asked to write them.
  assert.equal(managerQuestionNeedsRecordedLineupAnswer("Who is available?", band), true);
  assert.equal(managerQuestionNeedsRecordedLineupAnswer("Who is in the lineup?", band), true);
});

test("a question about a venue contact or dates is not a question about who is available", () => {
  for (const question of [
    "Who is the contact at Harbor Hall, and which dates are available?",
    "Who is the promoter, and is the venue available?", "What’s our next available date?"
  ]) {
    assert.equal(managerQuestionAsksWhoIsAvailable(question), false, question);
  }
  for (const question of [
    "Who is available?", "Who's available for Saturday?", "Who is available for Harbor Night?", "Who is not available?",
    "Who is in the lineup?", "Who is on our lineup?", "Who’s in the active lineup?", "What is our current lineup?", "What's the lineup?"
  ]) {
    assert.equal(managerQuestionAsksWhoIsAvailable(question), true, question);
  }
});

test("an availability question on a band with active people still reaches the provider", () => {
  const active = { ...band, members: [{ id: "m1", name: "Alex Player" }, { id: "m2", name: "Sam Player" }] };
  for (const question of ["Who is available?", "Who is available for Saturday?", "Who is in the lineup?", "Who is in our active lineup?", "What’s our lineup?"]) {
    assert.equal(managerQuestionNeedsRecordedLineupAnswer(question, active), false, question);
    assert.equal(managerQuestionNeedsRecordedDeskAnswer(question), false, question);
  }
  // The recorded answer stays with the records: it never sends anyone to a Manager lineup.
  const answer = deterministicManagerChat(active, "Who is available for Saturday?", now).answer;
  assert.doesNotMatch(answer, sendsToManagerForALineup);
  assert.doesNotMatch(answer, /Band profile/);
});

test("a band whose recorded people are all inactive is told to reactivate them, never to add performers", () => {
  const inactive = { ...band, inactivePeople: 2 };
  for (const question of ["Who is available?", "Who is in the lineup?", "Who has not responded?", "Package Example Hall"]) {
    const answer = deterministicManagerChat(inactive, question, now).answer;
    assert.match(answer, /inactive/i, question);
    assert.match(answer, /Open Band profile and tap Reactivate for each person who plays/, question);
    assert.doesNotMatch(answer, /add (?:the|your) lineup|add performers|add the real performers|add each person who plays/i, question);
  }
});

test("a band with active people still gets the recorded lineup", () => {
  const answer = deterministicManagerChat({ ...band, members: [{ id: "m", name: "Alex Player" }] }, "Who is in the lineup?", now).answer;
  assert.match(answer, /The active lineup is Alex Player/);
  assert.doesNotMatch(answer, /Band profile/);
});
