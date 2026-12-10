import "reflect-metadata";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import shared from "@storyboard/shared";
import callbackModule from "../dist/grokbot/grokbot-callback.controller.js";
import payloadModule from "../dist/grokbot/grokbot-payload.js";
import serviceModule from "../dist/grokbot/grokbot-escalations.service.js";

const { grokBotHandoffPacketSchema, grokBotReviewResultSchema, grokBotSuggestions } = shared;
const { grokBotAnswerSchema } = callbackModule;
const { buildGrokBotPayload } = payloadModule;
const { GrokBotEscalationsService } = serviceModule;

const packet = {
  version: 2,
  mode: "review_only",
  venue: {
    name: "Example Hall", city: "Example City", region: "EX", capacity: 250,
    relationship: "warm", lastContactedOn: "2030-01-03", showsPlayed: 2
  },
  contact: { name: "Example Booker", role: "Talent buyer", hasEmail: true, hasPhone: false },
  booking: { title: "Example spring date", stage: "offer", targetDate: "2030-04-19" },
  epk: {
    bandName: "Example Band", bookingPitch: "Live pop set for clubs.", homeMarket: "Example City", genres: ["Pop"], capacityRange: { min: 100, max: 350 },
    pressKitUrl: "https://band.example.test/epk", liveVideoUrl: null
  },
  timezone: "America/Chicago",
  availableDates: ["2030-04-19"],
  feeFloor: { amountMinor: 30000, currency: "USD" },
  talkingPoints: [{ topic: "Set", answer: "We offer a 75-minute set." }],
  doNotSay: ["Do not agree to any date, fee, or term."],
  ask: "Prepare questions about the venue’s available dates."
};

const result = {
  version: 2,
  outcome: "info_found",
  offeredDates: ["2030-04-19", "2030-04-20"],
  fee: { amountMinor: 45000, currency: "USD" },
  terms: "Flat guarantee, venue provides sound",
  nextStep: "Review the April date with the band.",
  notes: "The venue lists these dates as open.",
  draftReply: { subject: "April availability", body: "Thanks for the dates. Could you share your load-in details?" }
};

test("the signed payload carries a structured review-only packet and omits the dialable phone for it", () => {
  assert.equal(grokBotHandoffPacketSchema.safeParse(packet).success, true);
  const payload = buildGrokBotPayload({
    escalationId: "escalation_example", createdAt: new Date("2030-01-03T13:00:00Z"),
    artist: { id: "band_example", slug: "example-band", name: "Example Band" }, kind: "call",
    venue: { id: "venue_example", ...packet.venue }, venuePublicPhone: "+1 555 010 0000",
    opportunityId: "booking_example", replyId: null, summary: "Find contact details", deepLink: "https://app.example.test/booking",
    requestedBy: { id: "owner_example", name: null }, suggestedByApp: true, callbackUrl: "https://api.example.test/integrations/grokbot/callback",
    brief: { plan: null, guardrails: packet.doNotSay, text: "Prepare call notes for the band.", packet }
  });
  assert.deepEqual(payload.brief.packet, packet);
  assert.equal("publicPhone" in payload.venue, false);
  assert.equal(grokBotHandoffPacketSchema.safeParse({ ...packet, availableDates: ["2030-04-60"] }).success, false);
});

test("the version 2 result schema has no recipient, send switch, fake bookings, or invalid terms", () => {
  assert.deepEqual(grokBotReviewResultSchema.parse(result), result);
  for (const invalid of [
    { ...result, outcome: "booked" }, { ...result, offeredDates: ["2030-02-30"] },
    { ...result, fee: { amountMinor: -1, currency: "USD" } }, { ...result, send: true },
    { ...result, draftReply: { ...result.draftReply, to: "booker@example.test" } },
    { ...result, notes: "Write to booker@example.test" },
    { ...result, draftReply: { ...result.draftReply, body: "We are a covers band." } }
  ]) assert.equal(grokBotReviewResultSchema.safeParse(invalid).success, false, JSON.stringify(invalid));
  assert.equal(grokBotAnswerSchema.safeParse({ escalationId: "escalation_example", status: "answered", result }).success, true);
  assert.equal(grokBotAnswerSchema.safeParse({ escalationId: "escalation_example", status: "in_progress", result }).success, false);
  assert.equal(grokBotAnswerSchema.safeParse({ escalationId: "escalation_example", status: "answered", result, draftReply: result.draftReply }).success, false);
});

test("suggestions recognize terms, date conflicts, exhausted follow-ups, and missing email for active booking work", () => {
  const active = (id, changes = {}) => ({
    id, name: `Example ${id}`, doNotContact: false, hasEmail: true,
    hasPhone: false, hasWebsite: true, openHandoff: false, ...changes
  });
  const offer = (id, changes = {}) => ({ id, title: `Example ${id}`, venueName: null, doNotContact: false, openHandoff: false, ...changes });
  const suggestions = grokBotSuggestions([
    active("silent", { exhaustedFollowUps: true }),
    active("email-missing", { hasEmail: false, activeBooking: true }),
    active("blocked", { exhaustedFollowUps: true, doNotContact: true }),
    active("duplicate", { exhaustedFollowUps: true, openHandoff: true })
  ], [offer("terms", { hasTerms: true }), offer("conflict", { dateConflict: true })]);
  assert.deepEqual(new Set(suggestions.map((row) => row.venueId ?? row.opportunityId)), new Set(["silent", "email-missing", "terms", "conflict"]));
  assert.match(suggestions.find((row) => row.venueId === "silent").reason, /two follow-ups/i);
  assert.match(suggestions.find((row) => row.opportunityId === "conflict").reason, /conflict/i);
  assert.match(suggestions.find((row) => row.opportunityId === "terms").reason, /fee|terms/i);
});

test("the handoff guide's fictional examples match the packet and signed callback schemas", () => {
  const guide = readFileSync(new URL("../../../docs/grok-bot-handoff.md", import.meta.url), "utf8");
  const [outbound, inbound] = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]));
  assert.equal(grokBotHandoffPacketSchema.safeParse(outbound.brief.packet).success, true);
  assert.equal(grokBotAnswerSchema.safeParse(inbound).success, true);
  assert.equal(outbound.escalationId, inbound.escalationId);
});

const legacyResult = {
  outcome: "reached", summary: "The venue has an opening.", facts: [],
  nextSteps: ["Review the date"], booking: { reached: true, interest: "yes", datesOffered: ["2030-04-19"] }
};

for (const { route, submit } of [
  { route: "manual legacy result", submit: (service, row) =>
    service.recordResult(row.artistId, row.id, { ...legacyResult, followUpTask: true }, { id: "owner-1", email: "owner@example.test" }) },
  { route: "legacy callback result", submit: (service, row) =>
    service.receiveAnswer(grokBotAnswerSchema.parse({ escalationId: row.id, status: "in_progress", result: legacyResult })) },
  { route: "top-level callback draft", submit: (service, row) =>
    service.receiveAnswer(grokBotAnswerSchema.parse({ escalationId: row.id, status: "in_progress", draftReply: result.draftReply })) },
  { route: "note-only callback completion", submit: (service, row) =>
    service.receiveAnswer(grokBotAnswerSchema.parse({ escalationId: row.id, status: "answered", note: "The venue has an opening." })) }
]) {
  test(`a saved review-only handoff rejects a ${route} before writing anything`, async () => {
    const row = {
      id: "handoff-1", artistId: "band-1", requestedByOperatorId: "owner-1", status: "sent",
      approvedAt: new Date("2030-01-03T13:00:00Z"), opportunityId: "booking-1", venueId: null, replyId: "reply-1",
      briefing: { version: 1, packet }, summary: "Review an example booking", result: null
    };
    const writes = [];
    const write = (label, value) => async () => { writes.push(label); return value; };
    const client = {
      grokBotEscalation: {
        findFirst: async () => row, findUnique: async () => row,
        updateMany: write("result claim", { count: 1 }), update: write("handoff update", row)
      },
      bookingOpportunity: { updateMany: write("booking date", { count: 1 }) },
      task: { upsert: write("task", { id: "task-1" }) },
      workflowNotification: { create: write("notification", {}) },
      $transaction: async (callback) => callback(client)
    };
    const service = new GrokBotEscalationsService({ client }, null,
      { log: write("audit", {}) }, { prepareApproval: write("reply approval", { approval: { id: "approval-1" } }) },
      null, { createMany: write("result review", []) });
    const [outcome] = await Promise.allSettled([submit(service, row)]);

    assert.deepEqual(writes, []);
    assert.equal(outcome.status, "rejected");
    assert.equal(outcome.reason.getStatus(), 400);
    assert.match(outcome.reason.message, /version 2 result/i);
  });
}
