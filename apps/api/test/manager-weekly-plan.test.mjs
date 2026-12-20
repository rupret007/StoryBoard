import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildManagerWeeklyPlan, classifyWeeklyPlanApproval, managerQuestionAsksForWeeklyPlan, MANAGER_WEEKLY_PLAN_LIMITS } = require("../dist/manager/manager-plan.js");
const { managerWeeklyFocusTasks, deterministicManagerWorkSequence } = require("../dist/manager/manager-work-sequence.js");
const { managerMemoryReviewQueue } = require("../dist/manager/manager-memory-capture.js");

const now = new Date("2026-07-12T12:00:00.000Z");
const row = (id, actionType, payload, offset = 0) => ({ approvalId: id, title: `Draft ${id}`, actionType, payload, createdAt: new Date(now.getTime() + offset * 1000) });
const many = (count, prefix, actionType, payload) => Array.from({ length: count }, (_, i) => row(`${prefix}${i}`, actionType, payload, i));
const pitch = { campaign: { campaignId: "c1" }, drafts: [] };

test("weekly plan offers 5 pitches, 3 follow ups, and 2 posts and counts the rest", () => {
  const plan = buildManagerWeeklyPlan({ now, candidates: [...many(7, "p", "outbound_email_batch", pitch), ...many(4, "f", "outbound_email_batch", { followUp: {} }), ...many(3, "s", "social_post_batch", {})] });
  assert.deepEqual(plan.sections.map((s) => [s.kind, s.items.length, s.later]), [["pitch", 5, 2], ["follow_up", 3, 1], ["post", 2, 1]]);
  assert.equal(plan.headline, "Pitch these 5, follow up these 3, post these 2.");
  assert.equal(plan.draftsOnly, true);
  assert.equal(plan.approvalIds.length, 10);
  assert.deepEqual(MANAGER_WEEKLY_PLAN_LIMITS, { pitch: 5, follow_up: 3, post: 2 });
  assert.ok(plan.sections[2].items.every((item) => item.ownerOnly));
});

test("weekly plan skips empty buckets in the headline and is stable regardless of input order", () => {
  const candidates = [...many(2, "f", "outbound_email_batch", { followUp: {} })];
  assert.equal(buildManagerWeeklyPlan({ now, candidates }).headline, "Follow up these 2.");
  assert.deepEqual(buildManagerWeeklyPlan({ now, candidates: [...candidates].reverse() }).approvalIds, ["f0", "f1"]);
  const empty = buildManagerWeeklyPlan({ now, candidates: [] });
  assert.equal(empty.headline, "Nothing is waiting for your approval this week.");
  assert.deepEqual(empty.approvalIds, []);
});

test("weekly plan ignores duplicates, replies, holds, and drafts it cannot classify", () => {
  const plan = buildManagerWeeklyPlan({ now, candidates: [
    row("dup", "outbound_email_batch", pitch), row("dup", "outbound_email_batch", pitch),
    row("reply", "outbound_email_batch", { bookingReplyId: "r", campaign: {} }),
    row("hold", "calendar_hold_batch", {}), row("bare", "outbound_email_batch", null)
  ] });
  assert.deepEqual(plan.approvalIds, ["dup"]);
  assert.equal(classifyWeeklyPlanApproval({ actionType: "outbound_email_send_batch", payload: { proposedInCommand: true } }), "pitch");
});

test("weekly plan question detection", () => {
  assert.ok(managerQuestionAsksForWeeklyPlan("Give me our weekly plan"));
  assert.ok(managerQuestionAsksForWeeklyPlan("what is the plan for this week"));
  assert.ok(!managerQuestionAsksForWeeklyPlan("Which songs are missing lyrics?"));
});

test("focus tasks put actionable overdue work first", () => {
  const tasks = [
    { id: "t1", title: "Confirm the date", status: "todo", dueAt: new Date(now.getTime() - 86400000), ownerLabel: null },
    { id: "t2", title: "Send the poster", status: "todo", dueAt: new Date(now.getTime() + 86400000), ownerLabel: null },
    { id: "t3", title: "Book the van", status: "todo", dueAt: null, ownerLabel: null, prerequisites: [{ prerequisiteTask: { id: "t2", title: "Send the poster", status: "todo", dueAt: null } }] }
  ];
  const focus = managerWeeklyFocusTasks(deterministicManagerWorkSequence(tasks, now), 3);
  assert.deepEqual(focus.map((item) => item.taskId), ["t1", "t2"]);
  assert.equal(focus[0].overdue, true);
});

test("weekly plan reads stay pinned to the open band", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/manager/manager.service.ts", import.meta.url), "utf8");
  const weekly = source.slice(source.indexOf("async weeklyPlan"), source.indexOf("async plan("));
  const sequence = source.slice(source.indexOf("async workSequence"), source.indexOf("async weeklyPlan"));
  assert.match(weekly, /approvalRequest\.findMany\(\{\s*where: \{ artistId,/);
  assert.match(weekly, /this\.workSequence\(artistId/);
  assert.match(sequence, /task\.findMany\(\{\s*where: \{ artistId \}/);
  assert.match(weekly, /managerMemoryFact\.findMany\(\{ where: \{ artistId,/);
  assert.doesNotMatch(weekly, /artistId:\s*undefined/);
});

test("memory review queue lists only unconfirmed normal facts a person can manage", () => {
  const fact = (id, extra) => ({ id, key: id, value: `fact ${id}`, sourceType: "manager_chat", sensitivity: "normal", confirmedAt: null, archivedAt: null, updatedAt: now, ...extra });
  const queue = managerMemoryReviewQueue([
    fact("keep"), fact("confirmed", { confirmedAt: now }), fact("archived", { archivedAt: now }),
    fact("secret", { sensitivity: "sensitive" }), fact("profile", { sourceType: "operating_profile" }), fact("json", { value: { a: 1 } })
  ]);
  assert.deepEqual(queue.map((item) => item.id).sort(), ["json", "keep"]);
  assert.equal(queue.find((item) => item.id === "json").text, '{"a":1}');
});
