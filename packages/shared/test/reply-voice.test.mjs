import test from "node:test";
import assert from "node:assert/strict";
import {
  bookingCopyLintViolations, humanReplyAvailable, humanReplyDraft, lintReplyVoice, replySignerNameAllowed, replyVoiceSettingsSchema
} from "../dist/index.js";

const codes = (text) => lintReplyVoice(text).map((flag) => flag.code);

test("the voice lint flags each machine tell", () => {
  const cases = [
    ["dash", "We can do Friday — let me know."],
    ["dash", "We can do Friday – let me know."],
    ["stock_opener", "Hi Sam,\n\nI hope this email finds you well. We're free Friday."],
    ["stock_opener", "I'm reaching out to see if you have dates."],
    ["ai_word", "Let's delve into the details."],
    ["ai_word", "We're thrilled you wrote back."],
    ["ai_word", "We're excited to play your room."],
    ["ai_word", "We'd love to elevate your Friday night."],
    ["stock_closer", "Don't hesitate to reach out with questions."],
    ["stock_closer", "We look forward to the opportunity."],
    ["stiff_sign_off", "Talk then.\n\nBest regards,\nSam"],
    ["assistant_voice", "Great question! We play about 45 minutes."],
    ["assistant_voice", "This reply was AI-generated."],
    ["placeholder", "Sure. [Answer their question here.]"],
    ["list", "Here's what we need:\n- a PA\n- two mics"],
    ["list", "1. Load-in at 6"],
    ["formatting", "We are **available** Friday."],
    ["triplet", "Our set is energetic, polished, and memorable."],
    ["no_contractions", "We are free on Friday and we do not need a backline."],
    ["exclamations", "Awesome! See you Friday!"]
  ];
  for (const [code, text] of cases) assert.ok(codes(text).includes(code), `${code}: ${text}`);
  assert.equal(lintReplyVoice("x ".repeat(150)).at(-1).code, "too_long");
});

test("plain human replies pass, and quoted earlier mail is ignored", () => {
  for (const text of [
    "Hey Sam,\n\nFriday the 12th works for us. What time's load-in?\n\nThanks,\nJeff",
    "Hi,\n\nNo worries, thanks for letting me know.\n\nCheers,\nJeff",
    "Sam,\n\nYep, we can bring our own backline. Doors at 8 is fine.\n\nTalk soon,\nJeff",
    "We're good with load-in, set times, and the door deal."
  ]) assert.deepEqual(lintReplyVoice(text), [], text);
  const quoted = "Sounds good, see you then.\n\nOn Tue, Dec 1, 2026 at 9:00 AM Example Hall wrote:\n> We are thrilled — best regards\n> - item";
  assert.deepEqual(lintReplyVoice(quoted), []);
  const flag = lintReplyVoice("Friday works — thanks")[0];
  assert.equal(flag.code, "dash");
  assert.match(flag.excerpt, /Friday works/);
});

test("drafts read human, sign as the member, use the venue's details and vary by reply", () => {
  const base = { contactName: "Sam Rivera", venueName: "Example Hall", subject: "RE: Re: Booking", signerName: "Jeff", signOff: "vary", timeZone: "America/Chicago" };
  for (const tone of ["casual", "plain"]) {
    for (const category of ["yes", "offer", "date", "interested", "needs_info", "unknown", "decline"]) {
      for (const proposedDate of [null, "2026-12-12T20:00:00.000Z"]) {
        for (const seed of ["a", "b", "c", "d"]) {
          const draft = humanReplyDraft({ ...base, seed, tone, category, proposedDate });
          assert.ok(draft, category);
          assert.equal(draft.subject, "Re: Booking");
          assert.match(draft.body, /^(?:Hey|Hi|Hello)? ?(?:Sam|there)?,?\n\n|^Sam,\n\n/);
          assert.match(draft.body, /,\nJeff$/, "signed by the member");
          assert.doesNotMatch(draft.body, /Rivera|Stalemate|Rad Dad/, "first name only; never signs as the band");
          const expected = ["needs_info", "unknown"].includes(category) ? ["placeholder"] : [];
          assert.deepEqual(codes(draft.body), expected, `${tone}/${category}/${seed}`);
          assert.deepEqual(bookingCopyLintViolations(draft.body), []);
          if (proposedDate && ["yes", "date"].includes(category)) assert.match(draft.body, /Sat Dec 12/, "names the date they offered");
        }
      }
    }
  }
  const bodies = new Set(["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"].map((seed) => humanReplyDraft({ ...base, seed, tone: "casual", category: "interested" }).body));
  assert.ok(bodies.size >= 3, "wording varies across replies");
  const same = humanReplyDraft({ ...base, seed: "fixed", tone: "casual", category: "offer" });
  assert.deepEqual(humanReplyDraft({ ...base, seed: "fixed", tone: "casual", category: "offer" }), same, "stable for the same reply");
  const fixed = humanReplyDraft({ ...base, seed: "x", tone: "plain", category: "decline", signOff: "Cheers" });
  assert.match(fixed.body, /\n\nCheers,\nJeff$/);
  const noName = humanReplyDraft({ ...base, contactName: "booking@example.com", venueName: null, subject: null, seed: "x", tone: "casual", category: "interested" });
  assert.match(noName.body, /^(?:Hey there|Hi),\n/);
  assert.equal(noName.subject, "Re: Booking");
  assert.doesNotMatch(noName.body, /\{venue\}|\{date\}| at \.| for \./);
  for (const category of ["opt_out", "out_of_office", "automated", "bounce"]) {
    assert.equal(humanReplyDraft({ ...base, seed: "x", tone: "casual", category }), null);
    assert.equal(humanReplyAvailable(category), false);
  }
});

test("a member signs only as themselves", () => {
  assert.equal(replySignerNameAllowed("Jeff", "Jeff Example"), true);
  assert.equal(replySignerNameAllowed("jeff example", "Jeff  Example"), true);
  assert.equal(replySignerNameAllowed("Sam", "Jeff Example"), false);
  assert.equal(replySignerNameAllowed("Example", "Jeff Example"), false);
  assert.equal(replySignerNameAllowed("Jeff", null), false);
  assert.equal(replyVoiceSettingsSchema.safeParse({ signerOperatorId: "op1", signerName: "Jeff" }).data.signOff, "vary");
  assert.equal(replyVoiceSettingsSchema.safeParse({ signerOperatorId: "op1", signerName: "Jeff", signOff: "Warm regards" }).success, false);
  assert.equal(replyVoiceSettingsSchema.safeParse({ signerOperatorId: "op1", signerName: "Jeff", extra: 1 }).success, false);
});
