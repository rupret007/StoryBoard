import test from "node:test";
import assert from "node:assert/strict";
import {
  REPLY_TRIAGE_CATEGORIES,
  REPLY_TRIAGE_LIMIT,
  bookingCopyLintViolations,
  buildReplyTriage,
  replyCanBeAnswered,
  replyStarterDraft,
  replyTriageCategoryLabel,
  triageAgentReply,
  triageCampaignReply
} from "../dist/index.js";

const campaign = (patch) => ({ id: "r1", intent: null, processingStatus: "unread", answer: "none", proposedDate: null, ...patch });
const agent = (patch) => ({ id: "a1", classification: "unknown", status: "new", escalated: false, ...patch });

test("campaign replies: unread needs you, an open answer waits, reviewed or answered is handled", () => {
  assert.deepEqual(
    [triageCampaignReply(campaign({ intent: "offer" })).category, triageCampaignReply(campaign({ intent: "offer" })).state],
    ["offer", "needs_you"]
  );
  assert.equal(triageCampaignReply(campaign()).category, "unknown", "unanalyzed replies are unclear, not ignored");
  assert.equal(triageCampaignReply(campaign({ intent: "interested", proposedDate: "2031-06-14T00:00:00.000Z" })).category, "date");
  const waiting = triageCampaignReply(campaign({ intent: "interested", answer: "waiting" }));
  assert.deepEqual([waiting.state, waiting.priority, waiting.nextStep], ["waiting", 0, "A reply is waiting in Approvals."]);
  assert.equal(triageCampaignReply(campaign({ intent: "interested", answer: "answered" })).state, "handled");
  assert.equal(triageCampaignReply(campaign({ intent: "interested", processingStatus: "reviewed" })).state, "handled");
  assert.equal(triageCampaignReply(campaign({ intent: "out_of_office" })).state, "handled", "auto-replies never need a person");
});

test("agent replies map onto the same categories and states", () => {
  const cases = [
    [{ classification: "yes" }, "yes", "needs_you"],
    [{ classification: "counter_offer" }, "offer", "needs_you"],
    [{ classification: "offered_date", status: "pending_negotiation" }, "date", "needs_you"],
    [{ classification: "no" }, "decline", "needs_you"],
    [{ classification: "bounce_hard" }, "bounce", "needs_you"],
    [{ classification: "opt_out", status: "opted_out" }, "opt_out", "handled"],
    [{ classification: "opt_out" }, "opt_out", "handled"],
    [{ classification: "auto_reply" }, "automated", "handled"],
    [{ classification: "bounce_soft" }, "automated", "handled"],
    [{ classification: "needs_info", status: "approval_requested" }, "needs_info", "waiting"],
    [{ classification: "needs_info", status: "auto_answered" }, "needs_info", "handled"],
    [{ classification: "yes", status: "confirmed" }, "yes", "handled"]
  ];
  for (const [patch, category, state] of cases) {
    const decision = triageAgentReply(agent(patch));
    assert.deepEqual([decision.category, decision.state], [category, state], JSON.stringify(patch));
  }
  const drafted = triageAgentReply(agent({ classification: "needs_info", status: "answer_drafted" }));
  assert.equal(drafted.state, "needs_you");
  assert.match(drafted.nextStep, /drafted/);
  const escalated = triageAgentReply(agent({ classification: "unknown", status: "escalated", escalated: true }));
  assert.ok(escalated.priority > triageAgentReply(agent()).priority, "escalations rise inside their category");
});

const item = (patch) => ({
  source: "campaign", id: "x", category: "unknown", state: "needs_you", priority: 70, nextStep: "", from: "Example Hall",
  subject: "", snippet: "", receivedAt: "2030-03-10T00:00:00.000Z", href: "/", canPrepareReply: true, ...patch
});

test("the queue puts the most important first, then the longest wait, and counts the rest", () => {
  const queue = buildReplyTriage([
    item({ id: "late-offer", priority: 98, receivedAt: "2030-03-12T00:00:00.000Z" }),
    item({ id: "early-offer", priority: 98, receivedAt: "2030-03-11T00:00:00.000Z" }),
    item({ id: "question", priority: 85 }),
    item({ id: "w", state: "waiting", priority: 0 }),
    item({ id: "h1", state: "handled", priority: 0 }),
    item({ id: "h2", state: "handled", priority: 0 })
  ]);
  assert.deepEqual(queue.needsYou.map(({ id }) => id), ["early-offer", "late-offer", "question"]);
  assert.deepEqual(queue.waiting.map(({ id }) => id), ["w"]);
  assert.equal(queue.handledCount, 2);
  assert.equal(queue.hiddenCount, 0);
  const many = Array.from({ length: REPLY_TRIAGE_LIMIT + 4 }, (_, index) => item({ id: `r${String(index).padStart(3, "0")}` }));
  const capped = buildReplyTriage(many, 1000);
  assert.equal(capped.needsYou.length, REPLY_TRIAGE_LIMIT, "callers cannot widen the cap");
  assert.equal(capped.hiddenCount, 4);
});

test("starter answers are neutral, keep the thread subject and exist only where a person answers", () => {
  const draft = replyStarterDraft("interested", { contactName: "Sam", artistName: "Example Band", subject: "RE: Re: Booking — Example Band" });
  assert.equal(draft.subject, "Re: Booking — Example Band");
  assert.match(draft.body, /^Hi Sam,\n\n/);
  assert.match(draft.body, /Thanks,\nExample Band$/);
  assert.equal(replyStarterDraft("needs_info", { artistName: "Example Band" }).subject, "Re: Booking — Example Band");
  assert.match(replyStarterDraft("needs_info", { contactName: " ", artistName: "Example Band" }).body, /^Hi,\n/);
  for (const category of ["opt_out", "out_of_office", "automated", "bounce"]) {
    assert.equal(replyStarterDraft(category, { artistName: "Example Band" }), null, category);
    assert.equal(replyCanBeAnswered(category), false, category);
  }
  for (const category of REPLY_TRIAGE_CATEGORIES) {
    const text = [replyTriageCategoryLabel(category), triageCampaignReply(campaign()).nextStep,
      replyStarterDraft(category, { artistName: "Stalemate" })?.body ?? ""].join(" ");
    assert.deepEqual(bookingCopyLintViolations(text), [], category);
  }
});
