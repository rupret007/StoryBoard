import assert from "node:assert/strict";
import test from "node:test";
import {
  QUIET_AFTER_DAYS, QUIET_MAX_NUDGES, bookingCopyLintViolations, lintReplyVoice, parseQuietNudgeSourceKey,
  quietDecision, quietNudgeDraft, quietNudgePrepareSchema, quietNudgeSourceKey
} from "../dist/index.js";

const now = new Date("2026-12-04T18:00:00.000Z");
const daysAgo = (days) => new Date(now.getTime() - days * 86_400_000);
const base = (patch = {}) => ({
  stage: "conversation", lastVenueAt: daysAgo(10), lastOurAt: daysAgo(8), nudgesSent: 0,
  openNudge: false, doNotContact: false, hasEmail: true, ...patch
});

test("a venue is quiet only after we answered and the stage threshold passed", () => {
  assert.deepEqual(quietDecision(base(), now), { state: "quiet", daysQuiet: 8, step: 1 });
  assert.deepEqual(quietDecision(base({ lastOurAt: daysAgo(QUIET_AFTER_DAYS.conversation - 1) }), now), { state: "not_quiet", reason: "too_soon" });
  assert.deepEqual(quietDecision(base({ lastOurAt: daysAgo(QUIET_AFTER_DAYS.conversation) }), now).state, "quiet");
  assert.deepEqual(quietDecision(base({ stage: "offer", lastOurAt: daysAgo(QUIET_AFTER_DAYS.offer) }), now), { state: "quiet", daysQuiet: 4, step: 1 });
  assert.deepEqual(quietDecision(base({ stage: "offer", lastOurAt: daysAgo(3) }), now), { state: "not_quiet", reason: "too_soon" });
});

test("never a nudge when the band owes the answer, the venue never wrote, or the stage is wrong", () => {
  assert.equal(quietDecision(base({ lastOurAt: null }), now).reason, "we_owe_them");
  assert.equal(quietDecision(base({ lastVenueAt: daysAgo(5), lastOurAt: daysAgo(8) }), now).reason, "we_owe_them");
  assert.equal(quietDecision(base({ lastVenueAt: daysAgo(8), lastOurAt: daysAgo(8) }), now).reason, "we_owe_them");
  assert.equal(quietDecision(base({ lastVenueAt: null }), now).reason, "never_wrote");
  for (const stage of ["target", "outreach", "hold", "confirmed", "closed"]) {
    assert.equal(quietDecision(base({ stage }), now).reason, "stage", stage);
  }
});

test("do not contact, a waiting nudge, the nudge cap and a missing email all stop it", () => {
  assert.equal(quietDecision(base({ doNotContact: true }), now).reason, "do_not_contact");
  assert.equal(quietDecision(base({ openNudge: true }), now).reason, "nudge_waiting");
  assert.equal(quietDecision(base({ nudgesSent: QUIET_MAX_NUDGES }), now).reason, "max_nudges");
  assert.equal(quietDecision(base({ hasEmail: false }), now).reason, "no_email");
  assert.deepEqual(quietDecision(base({ nudgesSent: 1 }), now), { state: "quiet", daysQuiet: 8, step: 2 });
});

test("source keys round trip and reject anything else", () => {
  assert.equal(quietNudgeSourceKey("opp-1", 2), "quiet-nudge:opp-1:2");
  assert.deepEqual(parseQuietNudgeSourceKey("quiet-nudge:opp-1:2"), { opportunityId: "opp-1", step: 2 });
  for (const value of [null, undefined, "", "booking-reply:abc", "quiet-nudge:", "quiet-nudge:opp-1", "quiet-nudge:a:b:1", "quiet-nudge:opp:x"]) {
    assert.equal(parseQuietNudgeSourceKey(value), null, String(value));
  }
});

test("the prepare body takes both subject and body, or neither", () => {
  assert.equal(quietNudgePrepareSchema.safeParse({}).success, true);
  assert.equal(quietNudgePrepareSchema.safeParse({ subject: "Re: Friday", body: "Hi,\n\nAny update?\n\nThanks,\nSam" }).success, true);
  assert.equal(quietNudgePrepareSchema.safeParse({ subject: "Re: Friday" }).success, false);
  assert.equal(quietNudgePrepareSchema.safeParse({ body: "Any update?" }).success, false);
  assert.equal(quietNudgePrepareSchema.safeParse({ to: "someone@example.com" }).success, false);
});

test("every drafted follow-up reads human, signs as the member, and is stable per seed", () => {
  const bodies = new Set();
  for (const stage of ["conversation", "offer"]) {
    for (const tone of ["casual", "plain"]) {
      for (const step of [1, 2]) {
        for (const seed of ["a", "b", "c", "d", "e", "f"]) {
          for (const venueName of ["The Example Room", null]) {
            const context = { seed, stage, step, contactName: "Dana Example", venueName, subject: "Re: RE: Friday at the room", signerName: "Sam", signOff: "vary", tone };
            const draft = quietNudgeDraft(context);
            assert.deepEqual(quietNudgeDraft(context), draft, "same seed, same draft");
            assert.deepEqual(lintReplyVoice(draft.body), [], draft.body);
            assert.deepEqual(bookingCopyLintViolations(draft.body), [], draft.body);
            assert.doesNotMatch(draft.body, /\{venue\}|—/);
            assert.match(draft.body, /^(Hey|Hi) Dana,|^Dana,/);
            assert.match(draft.body, /\nSam$/);
            assert.equal(draft.subject, "Re: Friday at the room");
            bodies.add(draft.body);
          }
        }
      }
    }
  }
  assert.ok(bodies.size > 8, "wording varies");
  const fixed = quietNudgeDraft({ seed: "x", stage: "offer", step: 2, contactName: "info desk", venueName: "", subject: null, signerName: "Sam", signOff: "Cheers", tone: "plain" });
  assert.match(fixed.body, /^(Hi|Hello),\n/);
  assert.match(fixed.body, /Cheers,\nSam$/);
  assert.equal(fixed.subject, "Re: Booking");
  assert.match(quietNudgeDraft({ seed: "x", stage: "offer", step: 1, venueName: "The Example Room", subject: "", signerName: "Sam", signOff: "Thanks", tone: "plain" }).subject, /^Re: Show at The Example Room$/);
});
