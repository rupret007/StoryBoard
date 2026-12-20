import assert from "node:assert/strict";
import test from "node:test";
import { defaultBandPreferences } from "@storyboard/shared";
import pitch from "../dist/booking/outreach-intelligence.service.js";
import replies from "../dist/booking/booking-replies.service.js";
import social from "../dist/social/social-caption.service.js";
import manager from "../dist/manager/ask-storyboard.service.js";
import intents from "../dist/manager/ask-storyboard-answer.js";

const preferences = { ...defaultBandPreferences, writingVoice: "punk", defaultSignOff: "Cheers," };
const memoryRules = [{ text: "We like weekend gigs" }];
const client = {
  artist: { findUniqueOrThrow: async () => ({ name: "Test band" }) },
  bandVoicePreferences: { findUnique: async ({ where }) => {
    assert.deepEqual(where, { artistId: "a" });
    return preferences;
  } },
  bandMemoryRule: { findMany: async ({ where }) => {
    assert.deepEqual(where, { artistId: "a", enabled: true });
    return memoryRules;
  } }
};

test("pitch and tracked reply apply the band's closing and preserve saved URLs", async () => {
  const service = new pitch.OutreachIntelligenceService({ client });
  const pressKitUrl = "https://example.test/press--kit";
  service.workspace = async () => ({
    profile: { bandName: "Example", setLengthMinutes: 30, pressKitUrl },
    plan: { wave1: [{ id: "target", name: "Venue", kind: "promoter", city: "Winston-Salem" }], wave2: [], excluded: [] }
  });
  const draft = await service.pitch("a", "target");
  assert.match(draft.subject, /Winston Salem/);
  assert.match(draft.body, /30 minute.*Cheers,\nExample/s);
  assert.ok(draft.body.includes(pressKitUrl));
  const { data } = replies.rulesReplyAnalysis({
    fromEmail: "agent@example.test", subject: "Booking-inquiry", bodyText: "Please send the press kit.", receivedAt: new Date()
  }, { pressKitUrl, signerName: "Sam" }, { preferences, memoryRules });
  assert.match(data.suggestedReplyBody, /press--kit.*Cheers,\nSam/s);
  // Reply thread subjects stay exact so the venue thread keeps matching.
  assert.equal(data.suggestedReplySubject, "Re: Booking-inquiry");
});

test("Ask reads preferences without a provider and cleans cited provider prose", async () => {
  for (const question of ["What are our band rules?", "What is our band voice?", "What are our booking preferences?", "What does Duder remember about us?"]) {
    assert.equal(intents.askIntent(question).kind, "band_preferences");
  }
  const service = new manager.AskStoryBoardService({ client }, { log: async () => {} }, {
    answerRecordedQuestion: async (artistId, question, facts, lines) => {
      assert.ok(lines.join(" ").includes("We like weekend gigs"));
      return { answer: "Follow-up [[R1]]", citations: ["R1"] };
    }
  });
  service.overview = async () => ({ answer: "fallback", evidence: [{ id: "x", href: "/tasks", label: "Tasks", facts: {} }], useProvider: true });
  const result = await service.ask("a", {}, "Any updates?");
  assert.equal(result.answer, "Follow up [1]");
  assert.equal(result.citations[0].id, "x");
});

test("both social draft paths clean every caption without email closings", async () => {
  const service = new social.SocialCaptionService({ get: () => undefined }, { reserve: async () => {} }, { client });
  const input = { artistId: "a", voice: "stalemate", note: "Live-show at Burlington, Friday.", mediaKind: "video",
    show: { name: "Stalemate at Burlington Bar", place: "Burlington Bar", startsAt: "Friday" } };
  const provider = { responses: { create: async request => {
    assert.ok(request.input.includes("Writing voice: punk"));
    return { output_text: JSON.stringify({ platforms: ["facebook", "instagram", "youtube", "tiktok"].map(platform => ({
      platform, variants: ["Burlington-Bar Friday.", "Playing Burlington-Bar."].map(caption => ({
        caption, title: platform === "youtube" ? "Stalemate at Burlington Bar" : "", tags: ["stalemate"]
      }))
    })) }) };
  } } };
  for (const adapter of [undefined, provider]) {
    const result = await service.draft(input, adapter);
    for (const draft of result.drafts) {
      for (const row of [draft, ...draft.variants]) assert.doesNotMatch(row.caption, /[-—]|Cheers,/);
    }
  }
});

test("Ask Duder answers plain variations of band rules questions and keeps deterministic answers exact", async () => {
  for (const question of ["Show our band rules", "What are our band memory rules?", "List our preferences", "Tell me our band voice", "What does Duder remember?"]) {
    assert.equal(intents.askIntent(question).kind, "band_preferences", question);
  }
  for (const question of ["What are our open tasks?", "What is our next show?"]) {
    assert.notEqual(intents.askIntent(question).kind, "band_preferences", question);
  }
  // Deterministic answers quote recorded labels such as Load-in, so they stay exact.
  const plain = new manager.AskStoryBoardService({ client }, { log: async () => {} }, { answerRecordedQuestion: async () => null });
  plain.overview = async () => ({ answer: "Load-in 5:00 PM - doors 6:00 PM", evidence: [] });
  const fallback = await plain.ask("a", {}, "Any updates?");
  assert.equal(fallback.mode, "deterministic");
  assert.equal(fallback.answer, "Load-in 5:00 PM - doors 6:00 PM");
  // Older test doubles without the new tables still answer.
  const legacy = new manager.AskStoryBoardService({ client: { artist: { findUniqueOrThrow: async () => ({ name: "Test band" }) } } }, { log: async () => {} }, { answerRecordedQuestion: async () => null });
  legacy.overview = async () => ({ answer: "All good", evidence: [] });
  assert.equal((await legacy.ask("a", {}, "Any updates?")).answer, "All good");
});
