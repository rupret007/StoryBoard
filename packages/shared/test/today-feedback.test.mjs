import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { applyTodayFeedback, todayFeedbackSchema, todayKeyKind, todayCanMute } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const NOW = new Date("2026-12-03T18:00:00.000Z");
const later = (days) => new Date(NOW.getTime() + days * 86_400_000).toISOString();
const item = (key, title, kind = key.split(":")[0]) => ({ kind, key, title, detail: "x", href: "/x" });
const keys = (rows) => rows.map((row) => row.key);

test("done hides an item only while it is unchanged and for at most a week", () => {
  const records = [{ itemKey: "overdue_tasks", state: "done", title: "Clear 1 overdue task", hideUntil: later(7) }];
  let split = applyTodayFeedback([item("overdue_tasks", "Clear 1 overdue task")], records, NOW);
  assert.deepEqual([keys(split.visible), keys(split.hidden)], [[], ["overdue_tasks"]]);
  split = applyTodayFeedback([item("overdue_tasks", "Clear 2 overdue tasks")], records, NOW);
  assert.deepEqual(keys(split.visible), ["overdue_tasks"], "new work brings it back");
  split = applyTodayFeedback([item("overdue_tasks", "Clear 1 overdue task")], records, new Date(later(8)));
  assert.deepEqual(keys(split.visible), ["overdue_tasks"], "a week later it comes back");
});

test("snooze hides until its time; never hides for good except work in flight", () => {
  const records = [
    { itemKey: "offer_waiting:o1", state: "snoozed", title: "Answer the offer: Example", hideUntil: later(3) },
    { itemKey: "stalled_conversations", state: "never", title: "Nudge", hideUntil: null },
    { itemKey: "venue_replies", state: "never", title: "Read", hideUntil: null }
  ];
  const candidates = [item("offer_waiting:o1", "Answer the offer: Example"), item("stalled_conversations", "Nudge or close 2 quiet bookings"), item("venue_replies", "Read 1 venue reply")];
  let split = applyTodayFeedback(candidates, records, NOW);
  assert.deepEqual(keys(split.visible), ["venue_replies"], "a venue reply can never be muted");
  assert.deepEqual(split.hidden.map((row) => [row.key, row.state, row.until]), [
    ["offer_waiting:o1", "snoozed", later(3)], ["stalled_conversations", "never", null]
  ]);
  split = applyTodayFeedback(candidates, records, new Date(later(4)));
  assert.deepEqual(keys(split.visible), ["offer_waiting:o1", "venue_replies"]);
});

test("input and key checks", () => {
  assert.equal(todayFeedbackSchema.safeParse({ key: "overdue_tasks", action: "done" }).success, true);
  assert.equal(todayFeedbackSchema.safeParse({ key: "overdue_tasks", action: "snooze", days: 7 }).success, true);
  assert.equal(todayFeedbackSchema.safeParse({ key: "overdue_tasks", action: "snooze", days: 8 }).success, false);
  assert.equal(todayFeedbackSchema.safeParse({ key: "overdue_tasks", action: "done", days: 2 }).success, false);
  assert.equal(todayFeedbackSchema.safeParse({ key: "overdue_tasks", action: "delete" }).success, false);
  assert.equal(todayFeedbackSchema.safeParse({ key: "overdue_tasks", action: "done", extra: 1 }).success, false);
  assert.equal(todayKeyKind("offer_waiting:abc"), "offer_waiting");
  assert.equal(todayKeyKind("nope"), null);
  assert.deepEqual(["reconcile_approvals", "venue_replies", "agent_replies", "offer_waiting"].map(todayCanMute), [false, false, false, true]);
});
