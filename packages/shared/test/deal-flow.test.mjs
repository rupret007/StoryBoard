import test from "node:test";
import assert from "node:assert/strict";
import {
  DEAL_REVIEW_TASKS,
  OPEN_DEAL_STATUSES,
  bookingCopyLintViolations,
  dealAcceptDraft,
  dealAcceptSchema,
  dealAcceptTerms,
  dealCounterDraft,
  dealCounterSchema,
  dealDay,
  dealNextStep,
  dealStartSchema,
  dealTaskKey,
  formatDealDate,
  formatDealFee,
  isOpenDealStatus
} from "../dist/index.js";

const offer = { feeMinor: 40000, currency: "USD", date: "2027-03-13" };
const context = { contactName: "Example Booker", artistName: "Stalemate", subject: "Re: Booking — Stalemate" };

test("start takes exactly one of a reply or a booking", () => {
  assert.equal(dealStartSchema.safeParse({ replyId: "r1" }).success, true);
  assert.equal(dealStartSchema.safeParse({ opportunityId: "o1" }).success, true);
  assert.equal(dealStartSchema.safeParse({}).success, false);
  assert.equal(dealStartSchema.safeParse({ replyId: "r1", opportunityId: "o1" }).success, false);
  assert.equal(dealStartSchema.safeParse({ replyId: "r1", status: "accepted" }).success, false, "strict: no extra fields");
});

test("a counter needs a fee, a date or a note, and whole drafts only", () => {
  assert.equal(dealCounterSchema.safeParse({ feeMinor: 50000 }).success, true);
  assert.equal(dealCounterSchema.safeParse({ date: "2027-03-20" }).success, true);
  assert.equal(dealCounterSchema.safeParse({ note: "Could we play the early slot?" }).success, true);
  assert.equal(dealCounterSchema.safeParse({}).success, false);
  assert.equal(dealCounterSchema.safeParse({ feeMinor: -1 }).success, false);
  assert.equal(dealCounterSchema.safeParse({ feeMinor: 1.5 }).success, false);
  assert.equal(dealCounterSchema.safeParse({ date: "March 20" }).success, false);
  assert.equal(dealCounterSchema.safeParse({ feeMinor: 50000, subject: "Re: x" }).success, false);
  assert.equal(dealCounterSchema.safeParse({ feeMinor: 50000, subject: "Re: x", body: "Hi" }).success, true);
  assert.equal(dealCounterSchema.safeParse({ feeMinor: 50000, send: true }).success, false);
});

test("accept names its basis", () => {
  assert.equal(dealAcceptSchema.safeParse({ basis: "their_offer" }).success, true);
  assert.equal(dealAcceptSchema.safeParse({ basis: "our_counter" }).success, true);
  assert.equal(dealAcceptSchema.safeParse({}).success, false);
  assert.equal(dealAcceptSchema.safeParse({ basis: "whatever" }).success, false);
});

test("accept terms: their offer as offered, or our counter over their offer", () => {
  assert.deepEqual(dealAcceptTerms("their_offer", offer, null), { ok: true, terms: offer });
  const counter = { feeMinor: 50000, date: null, note: null, approvalId: "a1", at: "2026-12-03T00:00:00.000Z" };
  assert.deepEqual(dealAcceptTerms("our_counter", offer, counter), { ok: true, terms: { feeMinor: 50000, currency: "USD", date: "2027-03-13" } });
  assert.deepEqual(dealAcceptTerms("our_counter", offer, { ...counter, feeMinor: null, date: "2027-03-20" }).terms, { feeMinor: 40000, currency: "USD", date: "2027-03-20" });
  assert.equal(dealAcceptTerms("our_counter", offer, null).ok, false, "no counter to accept");
  const noDate = dealAcceptTerms("their_offer", { ...offer, date: null }, null);
  assert.equal(noDate.ok, false);
  assert.match(noDate.reason, /show date/);
});

test("statuses, task keys and next steps", () => {
  assert.deepEqual([...OPEN_DEAL_STATUSES], ["draft", "proposed", "negotiating"]);
  assert.equal(isOpenDealStatus("proposed"), true);
  assert.equal(isOpenDealStatus("accepted"), false);
  assert.equal(dealTaskKey("d1", "review"), "deal-flow:d1:review");
  assert.deepEqual(DEAL_REVIEW_TASKS.map(([key]) => key), ["review", "decide"]);
  assert.match(dealNextStep("proposed"), /Accept, counter or pass/);
  assert.match(dealNextStep("negotiating", true), /waiting in Approvals/);
  assert.match(dealNextStep("negotiating", false), /venue's answer to your counter/);
  assert.match(dealNextStep("accepted"), /Booked/);
  assert.match(dealNextStep("declined"), /Closed/);
});

test("dates and fees read plainly", () => {
  assert.equal(dealDay(new Date("2027-03-13T12:00:00.000Z")), "2027-03-13");
  assert.equal(dealDay("2027-03-13"), "2027-03-13");
  assert.equal(dealDay(null), null);
  assert.equal(dealDay("not a date"), null);
  assert.equal(formatDealDate("2027-03-13"), "Saturday, March 13, 2027");
  assert.equal(formatDealFee(40000, "USD"), "$400.00");
  assert.equal(formatDealFee(40000, "ZZZ").includes("400"), true);
});

test("starter counter and acceptance are short, neutral and pass the copy lint", () => {
  const counter = dealCounterDraft(context, offer, { feeMinor: 50000, date: "2027-03-20", note: "We can bring our own backline." });
  assert.equal(counter.subject, "Re: Booking — Stalemate");
  assert.match(counter.body, /^Hi Example,/);
  assert.match(counter.body, /Could we settle on \$500\.00 rather than \$400\.00\?/);
  assert.match(counter.body, /Would Saturday, March 20, 2027 work for you\?/);
  assert.match(counter.body, /We can bring our own backline\./);
  assert.match(counter.body, /Stalemate$/);
  const plain = dealCounterDraft({ ...context, contactName: null, subject: null }, { ...offer, feeMinor: null }, { feeMinor: 50000 });
  assert.equal(plain.subject, "Stalemate booking");
  assert.match(plain.body, /^Hi there,/);
  assert.doesNotMatch(plain.body, /rather than/);
  const accept = dealAcceptDraft(context, offer);
  assert.match(accept.body, /Stalemate is glad to confirm the show for Saturday, March 13, 2027 at \$400\.00\./);
  assert.match(accept.body, /Please send load-in, set times and the rest of the advance when you can\./);
  assert.doesNotMatch(accept.body, /We'll follow up about load-in/);
  assert.equal(dealAcceptDraft({ ...context, subject: "Booking" }, offer).subject, "Re: Booking");
  for (const text of [counter.subject, counter.body, plain.body, accept.subject, accept.body]) {
    assert.deepEqual(bookingCopyLintViolations(text), []);
  }
});
