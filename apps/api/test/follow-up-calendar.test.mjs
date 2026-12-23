import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import calendar from "../dist/booking/follow-up-calendar.js";
import { bookingReminderLine, outboundEmailBatchPayloadSchema } from "@storyboard/shared";

const now = new Date("2028-02-29T05:59:00Z"); // Feb 28, 23:59 in Chicago
const campaign = (id, start, end) => ({ campaign: { id, dateWindowStart: start && new Date(start), dateWindowEnd: end && new Date(end) } });

async function check(rows, asOf = now) {
  const calls = [];
  const table = (name, result = []) => {
    const read = async ({ where }) => {
      calls.push(name);
      assert.equal(where.artistId, "band");
      return result;
    };
    return { findUnique: read, findMany: read };
  };
  const db = {
    managerSettings: table("zone", { timezone: "America/Chicago" }),
    artistBookingProfile: table("profile", { preferredShowDays: [0, 1, 2, 3, 4, 5, 6] }),
    bandEvent: table("shows"), bookingOpportunity: table("holds"),
    memberUnavailability: table("blocks"), memberUnavailabilityRule: table("rules")
  };
  const results = await calendar.reminderDates(db, "band", asOf, rows, true);
  assert.deepEqual(calls.sort(), ["blocks", "holds", "profile", "rules", "shows", "zone"]);
  return results;
}

test("one and 101 reminder recipients use one band calendar with independent bounds in either order", async () => {
  const leap = campaign("leap", null, "2028-02-29");
  const one = await check([leap]);
  assert.deepEqual(one.get("leap").nights, ["2028-02-29"]);
  const rows = [leap, campaign("future", "2028-08-01", "2028-08-02"),
    campaign("startOnly", "2028-08-01", null), campaign("open", null, null),
    campaign("tooFar", "2030-01-01", "2030-01-31"), ...Array(96).fill(leap)];
  for (const order of [rows, [...rows].reverse()]) {
    const many = await check(order);
    assert.deepEqual(many.get("leap"), one.get("leap"));
    assert.deepEqual(many.get("future").nights, ["2028-08-01", "2028-08-02"]);
    assert.equal(many.get("open").nights.length, 60);
    assert.deepEqual(many.get("open").nights.slice(0, 6), ["2028-02-29", "2028-03-01", "2028-03-02", "2028-03-03", "2028-03-04", "2028-03-05"]);
    for (const id of ["startOnly", "tooFar"]) {
      assert.deepEqual(many.get(id).nights, []);
      assert.match(many.get(id).issue, /does not cover/);
    }
  }
  const midnight = await check(rows, new Date("2028-02-29T06:00:00Z"));
  assert.equal(midnight.get("leap").nights.length, 0);
  assert.match(midnight.get("leap").issue, /no future/);
});

test("reminder calendar evidence is optional for older records, strict and bounded for new ones", () => {
  const payload = { drafts: [{ message: { to: "booker@example.test", subject: "Show", body: "Hello" } }],
    followUp: { campaignId: "c", step: 1, deliveryMode: "draft_only", recipients: [{ recipientId: "r" }] } };
  assert.equal(outboundEmailBatchPayloadSchema.safeParse(payload).success, true);
  const valid = { start: null, end: "2028-02-29", nights: ["2028-02-29"] };
  const accepts = fields => outboundEmailBatchPayloadSchema.safeParse({
    ...payload, followUp: { ...payload.followUp, calendar: { ...valid, ...fields } }
  }).success;
  assert.equal(accepts({}), true);
  for (const bad of [{ start: "2027-02-29" }, { nights: Array(7).fill("2028-02-29") }, { artistId: "another" }]) {
    assert.equal(accepts(bad), false);
  }
});

test("custom headings can coexist with an exact date line but cannot add unreviewed dates", () => {
  const saved = { start: null, end: "2028-02-29", nights: ["2028-02-29"] };
  const check = body => calendar.currentReminder(saved, saved, [{ subject: "Open dates we can offer", body }]);
  const line = bookingReminderLine(saved.nights);
  assert.equal(check("Dates to discuss:\n" + line), true);
  assert.equal(check("Dates to discuss:\n" + line + "\nThanks!"), true);
  assert.equal(check("Dates to discuss:\nJan 15.\n" + line), false);
  for (const place of ["Tulsa, OK:", "Tulsa", "Dallas/Fort Worth:", "St. Paul (MN)", "Québec – Montréal"]) {
    assert.equal(check("Open dates we can offer in " + place + "\n" + line), true, place);
  }
  for (const heading of ["Here are the open dates we can offer in Tulsa:", "Open dates we can offer you:", "Dates to discuss: for your room"]) {
    assert.equal(check(heading + "\n" + line), true, heading);
    assert.equal(check(heading + " Jan 15\n" + line), false);
  }
  assert.equal(check("Open dates we can offer in Dallas/Fort Worth:\nJan 15\n" + line), false);
  assert.equal(check("Open dates we can offer in Tulsa on Jan 15:\n" + line), false);
  assert.equal(check("Dates to discuss: Jan 15.\n" + line), false);
  assert.equal(check(line.replace("Feb 29", "Jan 15")), false);
});

test("punctuation on a template heading is distinct from an extra date offer", () => {
  const saved = { start: null, end: "2028-02-29", nights: ["2028-02-29"] };
  const check = heading => calendar.currentReminder(saved, saved, [
    { subject: "Booking", body: heading + "\n" + bookingReminderLine(saved.nights) + "\nThanks" }
  ]);
  for (const mark of [":", ".", "?", " —", " -"]) {
    assert.equal(check("Open dates we can offer" + mark), true);
    assert.equal(check("Open dates we can offer" + mark + " Fri, Jan 15."), false);
  }
});

test("new choices need no reapproval if every reviewed night is still eligible", () => {
  const saved = { start: null, end: "2028-02-29", nights: ["2028-02-29"] };
  const check = dates => calendar.currentReminder(saved, dates, [{ subject: "Booking", body: bookingReminderLine(saved.nights) }]);
  assert.equal(check({ ...saved, nights: ["2028-02-28", ...saved.nights] }), true);
  assert.equal(check({ ...saved, nights: ["2028-02-28"] }), false);
  assert.equal(check({ ...saved, start: "2028-02-28" }), false);
});

test("plain wording and venue numbers do not count as additional reminder dates", () => {
  const dates = { start: null, end: null, nights: ["2028-02-29"] };
  const line = bookingReminderLine(dates.nights);
  const undated = { ...dates, nights: [] };
  const note = { subject: "Follow-up", body: "Happy to share open dates we can offer if helpful." };
  assert.equal(calendar.currentReminder(undated, dates, [note]), true);
  assert.equal(calendar.currentReminder(undefined, undefined, [note]), true);
  const check = intro => calendar.currentReminder(dates, dates, [{ subject: "Check in", body: intro + "\n" + line }]);
  for (const name of ["Club 101", "Room 7", "Studio 54", "The 1975"]) {
    assert.equal(check("Open dates we can offer at " + name + ":"), true, name);
  }
  for (const claim of ["Jan 15", "15 January", "02/27", "2028-02-27", "Sat, Feb 12", "Feb. 5th"]) {
    assert.equal(check("Open dates we can offer at Club 101: " + claim), false, claim);
    assert.equal(calendar.currentReminder(undefined, undefined, [{ subject: "", body: "Open dates we can offer: " + claim }]), false);
  }
  const dropped = { subject: "Check in", body: line.replace("A date to discuss:", "Let's try").replace("Feb 29", "Jan 15") };
  assert.equal(calendar.currentReminder(dates, dates, [{ ...note, body: line }, dropped]), false);
});
