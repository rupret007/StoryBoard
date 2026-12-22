import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";

const load = async (file) => {
  const module = await import(`../dist/booking/${file}.js`);
  return module.default ?? module;
};
const [{ OfferCoachController }, { offerCoachDraft }, { campaignOfferSource, campaignOfferWhere }] = await Promise.all([
  load("offer-coach.controller"), load("offer-coach-draft"), load("offer-coach-sources")
]);

test("a counter quotes only the accepted record amount and avoids an acceptance promise", () => {
  const result = offerCoachDraft({
    currency: "USD", nextStep: { kind: "counter", amountMinor: 42737 },
    payout: { lowMinor: 25100, highMinor: 79800 }, history: { medianMinor: 60999 }
  }, "Offer\nfor the spring");
  assert.deepEqual(result, {
    subject: "Re: Offer for the spring",
    body: "Hi,\n\nThanks for the offer. Would you be open to a $427.37 guarantee for the band?"
  });
  assert.deepEqual(bookingCopyLintViolations(result.body), []);
});

test("the echoed subject drops bidi overrides, invisible marks and control characters", () => {
  const draft = (subject) => offerCoachDraft({ currency: "USD", nextStep: { kind: "clarify", question: "door_costs" } }, subject).subject;
  assert.equal(draft("Offer\u202e for\u2066 Fri\u2069\u200b"), "Re: Offer for Fri");
  assert.equal(draft("Spring\u0000\u0007offer\u0085\u2028date\tTBD"), "Re: Spring offer date TBD");
  assert.equal(draft("Re:\u200f Show\u00ad night"), "Re: Show night");
  assert.equal(draft("\u202e\u200b\u0000"), "Booking terms", "a subject that is only hidden characters falls back");
  assert.equal(draft("Caf\u00e9 night"), "Re: Caf\u00e9 night", "ordinary accents stay");
});

test("the echoed subject also drops joiners, invisible operators, deprecated format controls and tag characters, and NBSP becomes a space", () => {
  const draft = (subject) => offerCoachDraft({ currency: "USD", nextStep: { kind: "clarify", question: "door_costs" } }, subject).subject;
  assert.equal(draft("Fri\u200cday\u200d show"), "Re: Friday show", "U+200C and U+200D");
  assert.equal(draft("a\u2061b\u2062c\u2063d\u2064e"), "Re: abcde", "U+2061 to U+2064");
  assert.equal(draft("x\u206ay\u206bz\u206c\u206d\u206e\u206f!"), "Re: xyz!", "U+206A to U+206F");
  assert.equal(draft("Offer\u{E0001}\u{E0041}\u{E0020}\u{E007F} now"), "Re: Offer now", "tag characters U+E0000 to U+E007F");
  assert.equal(draft("Sat\u00a0\u00a0Dec\u202f12\u2007show"), "Re: Sat Dec 12 show", "NBSP and its narrow and figure kin");
  assert.equal(draft("\u00a0\u200d\u{E0001}"), "Booking terms", "only invisible characters falls back");
  assert.equal(draft("\u{1F3B8} Night"), "Re: \u{1F3B8} Night", "a plain emoji outside the tag block stays");
});

test("a question is concise and omits estimated payouts and assumptions", () => {
  const result = offerCoachDraft({
    currency: "USD", nextStep: { kind: "clarify", question: "door_costs" },
    takeHome: { lowMinor: 5200, highMinor: 16000 }
  }, "Re: Date");
  assert.deepEqual(result, { subject: "Re: Date", body: "Hi,\n\nThanks for the offer. What would come out of ticket sales before the split?" });
  assert.equal(offerCoachDraft({ nextStep: { kind: "accept" } }, null), null);
  assert.doesNotMatch(offerCoachDraft({ nextStep: { kind: "counter", amountMinor: null } }, null).body, /[$\d]/);
});

test("the controller resolves the band's membership before reading and requires mutation access before drafting", async () => {
  const calls = [];
  const coach = {
    async list(artistId) { calls.push(["list", artistId]); return []; },
    async prepare(...args) { calls.push(["prepare", ...args]); return { approvalId: "approval" }; }
  };
  const membership = { async resolveArtistId(id, session, header) { calls.push(["scope", id, session, header]); return "verified"; } };
  const roles = { async assertCanMutateWorkflow(id, artistId) { calls.push(["role", id, artistId]); } };
  const controller = new OfferCoachController(coach, membership, roles);
  const operator = { id: "operator", email: "operator@example.test" };
  const session = { currentArtistId: "session-band" };
  await controller.list(operator, { storyboardSession: session }, "requested-band");
  const version = "a".repeat(64);
  await controller.prepare("campaign", "record", { version }, operator, { storyboardSession: session }, "requested-band");
  assert.deepEqual(calls, [
    ["scope", "operator", session, "requested-band"], ["list", "verified"],
    ["scope", "operator", session, "requested-band"], ["role", "operator", "verified"],
    ["prepare", "verified", "campaign", "record", version, { actorLabel: "operator@example.test", actorOperatorId: "operator" }]
  ]);
  await assert.rejects(controller.prepare("campaign", "record", { version, amountMinor: 1 }, operator, {}, "requested-band"),
    (error) => error.status === 400);
  const viewer = new OfferCoachController(coach, membership, { async assertCanMutateWorkflow() { throw new Error("Viewer"); } });
  await assert.rejects(viewer.prepare("campaign", "record", { version }, operator, {}, "requested-band"), /Viewer/);
  assert.equal(calls.filter(([key]) => key === "prepare").length, 1);
});

function campaign(patch = {}) {
  return {
    artistId: "band-1", id: "reply-1", recipientId: "recipient-1", subject: "Booking", receivedAt: new Date("2027-01-01T12:00:00Z"),
    providerThreadId: "thread", fromEmail: "booker@example.test", snippet: "We can do $300 flat. March 13 works for us.",
    proposedFeeMinor: 30000, proposedCurrency: "USD", proposedDate: new Date("2027-03-13T12:00:00Z"),
    materialConditions: null, analysisMode: "deterministic", intent: "offer", processingStatus: "unread", termsAppliedAt: null,
    opportunity: null,
    recipient: {
      contact: { artistId: "band-1", email: "booker@example.test", venueId: "venue-1" },
      opportunity: null, prospect: { artistId: "band-1", name: "Example Room", venue: null, opportunity: null }
    }, ...patch
  };
}

test("a tracked booking uses the verified contact, and a sender change blocks a draft", () => {
  const row = campaign();
  const source = campaignOfferSource(row);
  assert.equal(source.to, "booker@example.test");
  assert.equal(source.date, "2027-03-13");
  assert.equal(source.terms.guaranteeMinor, 30000);
  assert.equal(source.blocked, null);
  assert.match(campaignOfferSource(campaign({ fromEmail: "unknown@example.test" })).blocked, /different address/);
  assert.equal(campaignOfferSource(campaign({ processingStatus: "archived" })), null);
});

test("stored material conditions do not become pay unless the reply itself or a review recorded them", () => {
  const hidden = campaignOfferSource(campaign({
    snippet: "Let us talk about the date.",
    materialConditions: "We can do $800 flat.",
    proposedFeeMinor: 80000
  }));
  assert.equal(hidden.terms.guaranteeMinor, null);
  assert.equal(hidden.terms.kind, "unclear");
  const inTheReply = campaignOfferSource(campaign({ materialConditions: "We can do $800 flat." }));
  assert.equal(inTheReply.terms.guaranteeMinor, 30000);
  const reviewed = campaignOfferSource(campaign({
    snippet: "Let us talk about the date.",
    materialConditions: "We can do $800 flat.",
    proposedFeeMinor: 80000,
    analysisMode: "logged"
  }));
  assert.equal(reviewed.terms.guaranteeMinor, 80000);
});

test("offer checks read replies only for the open band", () => {
  assert.deepEqual(campaignOfferWhere("band-a"), {
    artistId: "band-a",
    recipient: { campaign: { artistId: "band-a" }, prospect: { artistId: "band-a" } }
  });
});

test("unreviewed extracted amounts and other bands' linked rows cannot supply missing facts", () => {
  const row = campaign({ snippet: "Let us talk about the fee.", proposedDate: null });
  row.recipient.contact.artistId = "other-band";
  row.opportunity = { artistId: "other-band", id: "foreign", targetDate: new Date("2027-04-01T00:00:00Z"), venue: { artistId: "other-band" } };
  const source = campaignOfferSource(row);
  assert.equal(source.opportunityId, null);
  assert.equal(source.venue, null);
  assert.equal(source.to, null);
  assert.equal(source.date, null);
  assert.equal(source.terms.guaranteeMinor, null);
});

test("the same band-scoped draft endpoint can review an escalated Booking Agent offer", async () => {
  const calls = [];
  const controller = new OfferCoachController(
    { async prepare(...args) { calls.push(args); return { approvalId: "agent-review" }; } },
    { async resolveArtistId() { return "example-band"; } },
    { async assertCanMutateWorkflow() {} }
  );
  const operator = { id: "operator", email: "operator@example.test" };
  const version = "b".repeat(64);
  assert.deepEqual(await controller.prepare("agent", "example-reply", { version }, operator, {}, "example-band"), { approvalId: "agent-review" });
  assert.deepEqual(calls, [["example-band", "agent", "example-reply", version, { actorLabel: operator.email, actorOperatorId: operator.id }]]);
});

test("a cancellation fee is not a show offer even when an earlier read recorded terms", () => {
  assert.equal(campaignOfferSource(campaign({ snippet: "We have to cancel your March 13 show. We can pay $300." })), null);
});
