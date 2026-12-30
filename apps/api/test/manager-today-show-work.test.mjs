import assert from "node:assert/strict";
import test from "node:test";
import { showPromotionTaskKey } from "@storyboard/shared";
import workMod from "../dist/manager-today/manager-today-show-work.js";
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

test("Home skips expired promotion tasks but keeps a reminder due today at the venue", async () => {
  const event = { id: "gig", title: "Friday night", timezone: venueZone, status: "confirmed", startsAt: new Date("2030-06-15T01:00:00Z") };
  const task = (step, date) => ({
    id: step, title: step, event, sourceKey: showPromotionTaskKey(event.id, step), dueAt: new Date(date)
  });
  const db = {
    task: { findMany: async () => [task("announce", "2030-05-20"), task("remind", "2030-06-12"), task("day-of", "2030-06-14")] },
    bandEvent: { findMany: async () => [] }
  };
  const due = (at) => todayPromotionCandidates(db, "band", "UTC", new Date(at));
  assert.deepEqual((await due("2030-06-13T04:59:00Z")).map(row => row.key), ["promotion_due:remind"]);
  assert.deepEqual(await due("2030-06-13T05:00:00Z"), []);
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
