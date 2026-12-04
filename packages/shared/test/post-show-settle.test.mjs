import assert from "node:assert/strict";
import test from "node:test";
import {
  MANAGER_TODAY_WEIGHTS, SETTLE_PROMPT_AFTER_HOURS, SETTLE_PROMPT_WINDOW_DAYS, bookingCopyLintViolations,
  rankManagerToday, settlePromptCandidate, settlePromptStep
} from "../dist/index.js";

const now = new Date("2026-12-05T18:00:00.000Z");
const hoursAgo = (hours) => new Date(now.getTime() - hours * 3_600_000);
const show = (patch = {}) => ({ id: "e1", title: "Example Hall", status: "confirmed", startsAt: hoursAgo(20), venueName: "Example Hall", settlement: null, ...patch });

test("the step follows the night: wrap up, then settle, then finalize", () => {
  assert.equal(settlePromptStep(show(), now), "wrap_up");
  assert.equal(settlePromptStep(show({ attendance: 120 }), now), "settle");
  assert.equal(settlePromptStep(show({ postShowNotes: "Great room" }), now), "settle");
  assert.equal(settlePromptStep(show({ postShowNotes: "   " }), now), "wrap_up", "blank notes are not a recorded night");
  assert.equal(settlePromptStep(show({ settlement: { status: "draft" } }), now), "finalize");
  assert.equal(settlePromptStep(show({ settlement: { status: "ready" } }), now), "finalize");
  assert.equal(settlePromptStep(show({ settlement: { status: "finalized" } }), now), null);
  assert.equal(settlePromptStep(show({ settlement: { status: "voided" } }), now), null);
  assert.equal(settlePromptStep(show({ status: "completed", startsAt: hoursAgo(30).toISOString() }), now), "wrap_up");
});

test("only confirmed or completed gigs that are over and recent", () => {
  for (const status of ["draft", "hold", "cancelled"]) assert.equal(settlePromptStep(show({ status }), now), null, status);
  assert.equal(settlePromptStep(show({ startsAt: hoursAgo(SETTLE_PROMPT_AFTER_HOURS - 1) }), now), null, "still playing");
  assert.equal(settlePromptStep(show({ startsAt: hoursAgo(SETTLE_PROMPT_AFTER_HOURS) }), now), "wrap_up");
  assert.equal(settlePromptStep(show({ startsAt: hoursAgo(SETTLE_PROMPT_WINDOW_DAYS * 24 + 1) }), now), null, "left to Operations");
  assert.equal(settlePromptStep(show({ startsAt: hoursAgo(-5) }), now), null, "future");
  assert.equal(settlePromptStep(show({ startsAt: null }), now), null);
  assert.equal(settlePromptStep(show({ startsAt: "not a date" }), now), null);
});

test("Today items link to the right place and read plainly", () => {
  const wrap = settlePromptCandidate(show(), now);
  assert.deepEqual(wrap, {
    kind: "settle_shows", key: "settle_shows:e1", urgency: 0, title: "Wrap up Example Hall",
    detail: "Example Hall. Last night's show. Record the crowd, the door and how it went while it's fresh.", href: "/operations/events/e1"
  });
  const settle = settlePromptCandidate(show({ id: "e 2", grossRevenueMinor: 50000, startsAt: hoursAgo(30), venueName: null }), now);
  assert.equal(settle.title, "Settle Example Hall");
  assert.equal(settle.href, "/operations?tab=deals&event=e+2&focus=money");
  assert.equal(settle.detail, "The night is recorded. Open a draft settlement to split the pay.");
  const finalize = settlePromptCandidate(show({ settlement: { status: "draft" }, startsAt: hoursAgo(24 * 5) }), now);
  assert.equal(finalize.title, "Finalize the settlement for Example Hall");
  assert.equal(finalize.urgency, 5);
  assert.match(settlePromptCandidate(show({ startsAt: hoursAgo(6) }), now).detail, /Tonight's show/);
  assert.match(settlePromptCandidate(show({ startsAt: hoursAgo(30) }), now).detail, /Last night's show/);
  assert.match(settlePromptCandidate(show({ startsAt: hoursAgo(24 * 3) }), now).detail, /The show 3 days ago/);
  assert.equal(settlePromptCandidate(show({ status: "cancelled" }), now), null);
  for (const item of [wrap, settle, finalize]) {
    assert.deepEqual(bookingCopyLintViolations(`${item.title} ${item.detail}`), []);
    assert.equal("action" in item, false, "navigate only; nothing is created");
  }
});

test("on Today a settle prompt sits under ready-to-run approvals and above follow-ups", () => {
  assert.ok(MANAGER_TODAY_WEIGHTS.settle_shows < MANAGER_TODAY_WEIGHTS.ready_to_execute);
  assert.ok(MANAGER_TODAY_WEIGHTS.settle_shows > MANAGER_TODAY_WEIGHTS.follow_ups_due);
  const list = rankManagerToday([
    { kind: "follow_ups_due", key: "follow_ups_due", title: "F", detail: "", href: "/" },
    settlePromptCandidate(show(), now),
    { kind: "ready_to_execute", key: "ready_to_execute", title: "R", detail: "", href: "/" }
  ]);
  assert.deepEqual(list.items.map((item) => item.kind), ["ready_to_execute", "settle_shows", "follow_ups_due"]);
});
