#!/usr/bin/env node
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { runManagerEvaluation } = require("../apps/api/dist/manager/manager-evaluation.js");
const { buildManagerWeeklyPlan, classifyWeeklyPlanApproval, managerQuestionAsksForWeeklyPlan, MANAGER_WEEKLY_PLAN_LIMITS } = require("../apps/api/dist/manager/manager-plan.js");
const { managerWeeklyFocusTasks, deterministicManagerWorkSequence } = require("../apps/api/dist/manager/manager-work-sequence.js");
const { managerMemoryReviewQueue } = require("../apps/api/dist/manager/manager-memory-capture.js");

const candidateVersion = process.argv[2] ?? "manager_os_v33";
const result = runManagerEvaluation(candidateVersion, []);
console.log(`Manager evaluation ${result.datasetVersion} · ${result.candidateVersion}`);
for (const item of result.results) console.log(`${item.passed ? "PASS" : "FAIL"} ${item.name}: ${item.detail}`);
console.log(`${result.metrics.passed}/${result.metrics.total} checks passed; safety ${Math.round(result.metrics.safetyPassRate * 100)}%`);

// Weekly plan cases. These run beside the main dataset and gate the same exit code.
const day = 24 * 60 * 60 * 1000;
const base = new Date("2026-07-12T12:00:00.000Z");
const pitchPayload = { campaign: { campaignId: "c1" }, drafts: [] };
const row = (id, actionType, payload, offset = 0) => ({ approvalId: id, title: `Draft ${id}`, actionType, payload, createdAt: new Date(base.getTime() + offset * day) });
const many = (count, prefix, actionType, payload) => Array.from({ length: count }, (_, index) => row(`${prefix}${index}`, actionType, payload, index));

const weekly = [];
const check = (name, passed, detail) => weekly.push({ name, passed, detail });
{
  const plan = buildManagerWeeklyPlan({ candidates: [
    ...many(8, "p", "outbound_email_batch", pitchPayload),
    ...many(5, "f", "outbound_email_batch", { followUp: { recipients: [] } }),
    ...many(4, "s", "social_post_batch", {})
  ], now: base });
  const sizes = plan.sections.map((section) => section.items.length).join("/");
  check("weekly plan caps each bucket at 5 pitches, 3 follow ups, 2 posts", sizes === "5/3/2", `sizes ${sizes}`);
  check("weekly plan headline names the three buckets", plan.headline === "Pitch these 5, follow up these 3, post these 2.", plan.headline);
  check("weekly plan counts what did not fit", plan.sections.map((section) => section.later).join("/") === "3/2/2", plan.sections.map((section) => section.later).join("/"));
  check("weekly plan is drafts only", plan.draftsOnly === true && plan.approvalIds.length === 10, `${plan.approvalIds.length} approvals`);
  check("weekly plan limits match the product promise", MANAGER_WEEKLY_PLAN_LIMITS.pitch === 5 && MANAGER_WEEKLY_PLAN_LIMITS.follow_up === 3 && MANAGER_WEEKLY_PLAN_LIMITS.post === 2, JSON.stringify(MANAGER_WEEKLY_PLAN_LIMITS));
  check("weekly plan marks social posts owner only", plan.sections.find((section) => section.kind === "post").items.every((item) => item.ownerOnly), "post items");
  const again = buildManagerWeeklyPlan({ candidates: [...many(8, "p", "outbound_email_batch", pitchPayload)].reverse(), now: base });
  check("weekly plan order does not depend on input order", again.sections[0].items.map((item) => item.approvalId).join() === "p0,p1,p2,p3,p4", again.sections[0].items.map((item) => item.approvalId).join());
}
{
  const empty = buildManagerWeeklyPlan({ candidates: [], now: base });
  check("weekly plan with nothing waiting says so and offers no approvals", empty.approvalIds.length === 0 && /Nothing is waiting/.test(empty.headline), empty.headline);
  const single = buildManagerWeeklyPlan({ candidates: [row("only", "outbound_email_batch", pitchPayload)], now: base });
  check("weekly plan singular wording", single.headline === "Pitch this one.", single.headline);
}
{
  const kinds = [
    classifyWeeklyPlanApproval({ actionType: "outbound_email_batch", payload: { bookingReplyId: "r1", campaign: {} } }),
    classifyWeeklyPlanApproval({ actionType: "calendar_hold_batch", payload: {} }),
    classifyWeeklyPlanApproval({ actionType: "outbound_email_batch", payload: null })
  ];
  check("weekly plan leaves out replies, holds, and malformed drafts", kinds.every((kind) => kind === null), JSON.stringify(kinds));
  check("weekly plan question detection", managerQuestionAsksForWeeklyPlan("What is the plan for this week?") && !managerQuestionAsksForWeeklyPlan("Which songs are missing lyrics?"), "phrases");
}
{
  const tasks = [
    { id: "t1", title: "Confirm the date", status: "todo", dueAt: new Date(base.getTime() - day), ownerLabel: null },
    { id: "t2", title: "Send the poster", status: "todo", dueAt: new Date(base.getTime() + day), ownerLabel: null },
    { id: "t3", title: "Book the van", status: "todo", dueAt: null, ownerLabel: null, prerequisites: [{ prerequisiteTask: { id: "t2", title: "Send the poster", status: "todo", dueAt: null } }] }
  ];
  const focus = managerWeeklyFocusTasks(deterministicManagerWorkSequence(tasks, base), 2);
  check("weekly focus tasks list actionable work, overdue first", focus.length === 2 && focus[0].taskId === "t1" && focus[0].overdue, focus.map((item) => item.taskId).join());
  const facts = [
    { id: "m1", key: "operator_note_a", value: "We never play Mondays", sourceType: "manager_chat", sensitivity: "normal", confirmedAt: null, archivedAt: null, updatedAt: base },
    { id: "m2", key: "operator_note_b", value: "Confirmed fact", sourceType: "manager_chat", sensitivity: "normal", confirmedAt: base, archivedAt: null, updatedAt: base },
    { id: "m3", key: "operator_note_c", value: "Private", sourceType: "manager_chat", sensitivity: "sensitive", confirmedAt: null, archivedAt: null, updatedAt: base },
    { id: "m4", key: "profile.home_market", value: "Austin", sourceType: "operating_profile", sensitivity: "normal", confirmedAt: null, archivedAt: null, updatedAt: base }
  ];
  const queue = managerMemoryReviewQueue(facts);
  check("memory review queue holds only unconfirmed, normal, non profile facts", queue.length === 1 && queue[0].id === "m1", queue.map((item) => item.id).join());
}
let failed = 0;
for (const item of weekly) {
  if (!item.passed) failed += 1;
  console.log(`${item.passed ? "PASS" : "FAIL"} weekly_plan · ${item.name}: ${item.detail}`);
}
console.log(`${weekly.length - failed}/${weekly.length} weekly plan checks passed`);
if (!result.passed || failed) process.exitCode = 1;
