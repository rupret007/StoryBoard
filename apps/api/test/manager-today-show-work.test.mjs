import assert from "node:assert/strict";
import test from "node:test";
import { showPromotionTaskKey } from "@storyboard/shared";
import workMod from "../dist/manager-today/manager-today-show-work.js";
import { deterministicEventDayOf } from "../dist/operations/event-day-of.js";
import { deterministicShowReadiness } from "../dist/operations/event-readiness.js";

const { todayAdvanceCandidates, todayPromotionCandidates } = workMod;
const now = new Date("2030-06-16T02:00:00Z");
const venueZone = "America/Chicago";

test("advance work links to the show editor with the venue-local show date", () => {
  const [candidate] = todayAdvanceCandidates([{
    eventId: "show-a", title: "Example show", startsAt: "2030-06-16T03:00:00Z", timezone: venueZone, daysUntil: 1,
    gaps: [
      { category: "deal", code: "fee_missing", title: "Fee missing", detail: "Review the agreement." },
      { category: "schedule", code: "set_time_missing", title: "Set time missing", detail: "No set time is recorded.", nextAction: "Confirm the set time." }
    ]
  }], "UTC", now);
  assert.equal(candidate.kind, "advance_due");
  assert.equal(candidate.dueOn, "2030-06-15");
  assert.equal(candidate.dueType, "show_date");
  assert.equal(candidate.href, "/operations?tab=events&event=show-a&focus=details");
  assert.match(candidate.detail, /No set time is recorded\. Confirm the set time\./);
});

test("promotion uses the venue's day boundary and skips reminders for past shows", async () => {
  const recent = { id: "show-a", title: "Example show", timezone: venueZone, startsAt: new Date("2030-06-16T00:30:00Z"), status: "confirmed" };
  const past = { ...recent, id: "show-b", startsAt: new Date("2030-06-15T00:30:00Z") };
  const task = (event, step, date) => ({
    id: `${event.id}-${step}`, title: "Review promotion", sourceKey: showPromotionTaskKey(event.id, step),
    dueAt: new Date(`${date}T00:00:00Z`), event
  });
  const prisma = {
    task: { findMany: async ({ where }) => {
      assert.equal(where.artistId, "band-a");
      assert.equal(where.event.artistId, "band-a");
      return [
        task(recent, "day-of", "2030-06-15"), task(recent, "thank", "2030-06-16"),
        task(past, "day-of", "2030-06-14"), task(past, "thank", "2030-06-15")
      ];
    } },
    bandEvent: { findMany: async ({ where }) => {
      assert.equal(where.artistId, "band-a");
      return [];
    } }
  };
  const due = await todayPromotionCandidates(prisma, "band-a", "UTC", now);
  assert.deepEqual(due.map(({ href }) => href), [
    "/operations/events/show-a/promotion?step=day-of#day-of",
    "/operations/events/show-b/promotion?step=thank#thank"
  ]);
});

test("Today's missing lineup for a confirmed gig opens Band profile at Band members", () => {
  const show = deterministicShowReadiness({
    id: "show-empty", type: "gig", status: "confirmed", title: "Harbor Night",
    startsAt: new Date("2030-06-18T03:00:00Z"), participants: [], tasks: [], deals: [], invoices: []
  }, [], now);
  const [step] = todayAdvanceCandidates([{ ...show, timezone: venueZone }], venueZone, now);
  assert.equal(step.key, "advance_due:show-empty:no_active_lineup");
  assert.equal(step.href, "/band#band-members");
});

test("Home and show readiness keep the booked day when only the start time is missing", () => {
  const event = {
    id: "matinee", title: "Spring matinee", type: "gig", status: "confirmed", startsAt: null,
    opportunity: { targetDate: new Date("2031-04-17T12:00:00Z") },
    participants: [], tasks: [], deals: [], invoices: [], schedule: [], currency: "USD"
  };
  const show = deterministicShowReadiness(event, [], now);
  const [step] = todayAdvanceCandidates([{ ...show, timezone: null }], venueZone, now);
  assert.equal(step.dueOn, "2031-04-17");
  assert.equal(step.dueType, "show_date");
  assert.match(step.title, /start time/i);
  assert.match(show.headline, /Apr 17, 2031/);
  assert.equal(show.startsAt, null);
  const dayOf = deterministicEventDayOf(event, show, [], now);
  assert.match(dayOf.headline, /Apr 17, 2031/);
  assert.doesNotMatch([step.detail, show.headline, dayOf.headline].join(" "), /needs a date|date is missing|\d+:\d+/i);
});
