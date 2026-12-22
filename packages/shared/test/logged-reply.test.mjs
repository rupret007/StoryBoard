import test from "node:test";
import assert from "node:assert/strict";
import { bookingCopyLintViolations, isLoggedReplyThread, loggedReplySchema, readLoggedReply, readLoggedReplyDate, readLoggedReplyFee } from "../dist/index.js";

const today = "2026-12-04"; // a Friday

test("dates: named, numeric, relative and weekdays, always from today on", () => {
  const cases = [
    ["Can you do Dec 12?", "2026-12-12"],
    ["How about December 19th, 2026", "2026-12-19"],
    ["We have 12/12 open", "2026-12-12"],
    ["1/9/27 works", "2027-01-09"],
    ["We have Jan 9", "2027-01-09"],
    ["Can you play tonight?", "2026-12-04"],
    ["tomorrow night is open", "2026-12-05"],
    ["this Saturday?", "2026-12-05"],
    ["next Friday", "2026-12-11"],
    ["Friday works", "2026-12-04"],
    ["thurs the 10th", "2026-12-10"],
    ["Nov 2 was great, want Dec 18?", "2026-12-18"],
    ["We sat down and talked about it", null],
    ["No dates yet", null],
    ["Feb 30 maybe", null]
  ];
  for (const [text, expected] of cases) assert.equal(readLoggedReplyDate(text, today), expected, text);
});

test("a weekday prefix qualifies the explicit date in a logged reply", () => {
  const cases = [
    ["Friday, January 15 works", "2027-01-15"],
    ["Fri. 1/15/27 works", "2027-01-15"],
    ["Friday, January 16 works", null],
    ["Fri 1/16/27 works", null],
    ["Saturday, January 15. January 22 works.", "2027-01-22"],
    ["Friday works. January 16 works too.", "2026-12-04"]
  ];
  for (const [text, expected] of cases) assert.equal(readLoggedReply(text, today).proposedDate, expected, text);
});

test("fees: dollars, thousands and words; splits are left to the person", () => {
  assert.equal(readLoggedReplyFee("We can do $300 guarantee"), 30000);
  assert.equal(readLoggedReplyFee("$1,500 flat"), 150000);
  assert.equal(readLoggedReplyFee("$1.5k"), 150000);
  assert.equal(readLoggedReplyFee("$250.50"), 25050);
  assert.equal(readLoggedReplyFee("200 bucks and a bar tab"), 20000);
  assert.equal(readLoggedReplyFee("70/30 door split"), null);
  assert.equal(readLoggedReplyFee("doors at 8"), null);
});

test("intent: offer, date, interest, question, decline and out of office", () => {
  const read = (text) => readLoggedReply(text, today);
  assert.deepEqual(read("Can do Sat Dec 12, $300 guarantee. Load in at 7?"), { intent: "offer", proposedDate: "2026-12-12", proposedFeeMinor: 30000, questions: ["Load in at 7?"], repitch: null, optOut: false });
  assert.equal(read("We could use you next Friday").intent, "interested");
  assert.equal(read("Sounds good, let's do it").intent, "interested");
  assert.equal(read("Door deal, 70/30").intent, "offer");
  assert.equal(read("Send me some links and your draw?").intent, "needs_info");
  assert.equal(read("We don't have a PA, can you bring one?").intent, "needs_info", "not a decline");
  assert.equal(read("Sorry, we're booked through March").intent, "decline");
  assert.equal(read("Not a fit for us").intent, "decline");
  assert.equal(read("We're booked Friday but have Dec 19").intent, "interested", "a date beats a soft no");
  assert.equal(read("I'm out of the office until Monday").intent, "out_of_office");
  assert.equal(read("ok").intent, "unknown");
  assert.equal(read("Sorry, we're booked through March").repitch, null, "a closure with no ask to come back is not a re-pitch");
});

test("a 'try us again later' reply is a pass with a re-pitch day, not a drop", () => {
  const read = (text) => readLoggedReply(text, "2026-12-13");
  const spring = read("Try us again in the spring");
  assert.equal(spring.intent, "decline");
  assert.deepEqual(spring.repitch, { phrase: "in the spring", repitchOn: "2027-03-01" });
  // The busy season must not win over the come-back season.
  assert.deepEqual(read("Thanks! We're full this winter, try us in spring.").repitch, { phrase: "in spring", repitchOn: "2027-03-01" });
  assert.deepEqual(read("Reach out in a couple months").repitch, { phrase: "in a couple months", repitchOn: "2027-02-13" });
  assert.equal(read("We're fully booked this winter.").repitch, null);
  // A date or a fee is an offer, not a later.
  assert.equal(read("Can you do Jan 9 for $400? Otherwise try us in the spring").repitch, null);
});

test("an opt-out wins over try-again, the same sentence a Gmail reply calls opt-out", () => {
  const read = readLoggedReply("Please remove me from your list. Try again in spring.", "2026-12-13");
  assert.equal(read.intent, "unknown");
  assert.equal(read.repitch, null);
  assert.equal(read.optOut, false);
  const takenOff = readLoggedReply("Take us off. Try again later", "2026-12-13");
  assert.equal(takenOff.intent, "decline");
  assert.equal(takenOff.repitch, null);
  assert.equal(takenOff.optOut, true);
  const later = readLoggedReply("love to hear from you in the spring!", "2026-12-13");
  assert.equal(later.intent, "decline");
  assert.equal(later.optOut, false);
  assert.deepEqual(later.repitch, { phrase: "in the spring", repitchOn: "2027-03-01" });
});

test("a reschedule that says take us off is not an opt-out and does not close the booking", () => {
  const schedules = [
    "can you take us off the 12th and move us to the 19th?", "take us off the hold list for the 18th",
    "Please take us off Friday, we double booked", "TAKE US OFF THE 12TH", "take us off Monday",
    "take us off the 18th", "please take me off Dec 12", "take us off the calendar for Saturday",
    "take us off the show on the 19th", "take us off the booking", "Take us off hold",
    "take me off the 3rd and add the 10th", "can you take us off 12/19?", "take us off next Friday",
    "Take us off the bill", "please take me off June 8", "take us off our hold for Friday the 18th",
    "take us off the 12th. Try again later", "take us off the gig"
  ];
  for (const text of schedules) {
    const read = readLoggedReply(text, "2026-12-13");
    assert.equal(read.optOut, false, text);
    assert.equal(read.intent === "decline" && read.repitch === null && !read.proposedDate, false, text);
  }
  const guest = readLoggedReply("Take me off the guest list", "2026-12-13");
  assert.equal(guest.optOut, false);
  assert.equal(guest.intent, "unknown");
  assert.equal(guest.repitch, null);
  const later = readLoggedReply("take us off the roster. Try again later", "2026-12-13");
  assert.equal(later.optOut, false);
  assert.equal(later.repitch, null, "an unclear take-off is not turned into nurture");
});

test("the input is strict, dates are real, and logged threads are marked", () => {
  const ok = { recipientId: "r1", channel: "phone", text: "Talked to Sam, they want Dec 12" };
  assert.equal(loggedReplySchema.safeParse(ok).success, true);
  assert.equal(loggedReplySchema.safeParse({ ...ok, channel: "fax" }).success, false);
  assert.equal(loggedReplySchema.safeParse({ ...ok, proposedDate: "2026-02-30" }).success, false);
  assert.equal(loggedReplySchema.safeParse({ ...ok, proposedDate: null, proposedFee: null, intent: "offer" }).success, true);
  assert.equal(loggedReplySchema.safeParse({ ...ok, send: true }).success, false);
  assert.equal(loggedReplySchema.safeParse({ ...ok, text: "x".repeat(2001) }).success, false);
  assert.equal(isLoggedReplyThread("logged:r1"), true);
  assert.equal(isLoggedReplyThread("18c0ffee"), false);
  assert.equal(isLoggedReplyThread(null), false);
  assert.deepEqual(bookingCopyLintViolations("Phone call Text Instagram Their own email In person"), []);
});

test("dates: a night on hold for another band, or taken, is not the offered date", () => {
  const cases = [
    ["Sounds great. June 8 is already on hold for another band.", null],
    ["June 8 is already on hold for another band, but June 12 is open if you want it.", "2027-06-12"],
    ["Dec 12 is taken, but Dec 19 works", "2026-12-19"],
    ["Can you do Dec 12?", "2026-12-12"]
  ];
  for (const [text, expected] of cases) assert.equal(readLoggedReplyDate(text, today), expected, text);
  const held = readLoggedReply("Sounds great. June 8 is already on hold for another band.", today);
  assert.equal(held.proposedDate, null);
});

test("logged disruptions, old quoted offers and automatic responses cannot prefill terms", () => {
  for (const body of [
    "We have to cancel your March 19 set. $300 cancellation fee.",
    "Please remove us from your list. March 19 is available for $300.",
    "We're passing this time.\n\nOn Monday, Example wrote:\n> March 19 for $300?",
    "Automatic reply: Away until March 19."
  ]) {
    const reading = readLoggedReply(body, "2027-01-11");
    assert.equal(reading.proposedDate, null, body);
    assert.equal(reading.proposedFeeMinor, null, body);
    assert.equal(reading.repitch, null, body);
  }
});

test("a new invitation in a call note cannot revive a past show or canceled slot", () => {
  const day = text => readLoggedReply(text, "2026-12-04").proposedDate;
  assert.equal(day("Nov 2 was great, want Dec 18?"), "2026-12-18");
  assert.equal(day("We canceled your Nov 2 show, want Dec 18?"), null);
  assert.equal(day("Nov 2 was great, want Dec 18? Maybe."), null);
});

test("a hand-entered hold proposal or withdrawal requires review, including conflicting terms", () => {
  for (const text of [
    "We can no longer offer you a hold on March 12.",
    "We're not booking new acts. You still have the March 19 hold.",
    "We could offer you second hold on March 12 for $500.",
    "We aren't booking new acts, but could you play March 19?"
  ]) {
    const note = readLoggedReply(text, today);
    assert.equal(note.intent, "unknown", text);
    assert.equal(note.proposedDate, null, text);
    assert.equal(note.proposedFeeMinor, null, text);
    assert.ok(note.reviewAction, text);
    assert.equal(note.optOut, false, text);
  }
  assert.equal(readLoggedReply("We're not booking new acts yet. Please check back in April.", today).repitch?.repitchOn, "2027-04-01");
  assert.equal(readLoggedReply("Remove us from your mailing list. We're not taking new artists.", today).optOut, true);
  assert.equal(readLoggedReply("Can you open on March 19?", today).proposedDate, "2027-03-19");
});
