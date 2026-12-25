import {
  asksAboutMarketPitch, bandInstantDay, bandShortDayLabel, bookingStageLabel, describeWorkspaceCatalogStatus, describeTaskDueDate, formatRecordedShowTime, prospectStatusLabel, SHOW_FORECAST_MIN_COMPARABLES,
  type UnsettledShowsHint
} from "@storyboard/shared";
import type { ManagerGoalTargetDirection, ManagerWorkstream } from "../generated/prisma/enums";
import { approvalLifecycleStage, type ApprovalLifecycleStage } from "../approvals/approval-lifecycle";
import type { ShowReadiness } from "../operations/event-readiness";
import type { EventDayOfView } from "../operations/event-day-of";
import type { ProjectReadiness } from "../operations/project-plan";
import type { ManagerOutcomeReview } from "./manager-outcome-review";
import type { ManagerContextHealth } from "./manager-context-health";
import type { ManagerKnowledgeHealth } from "./manager-knowledge-health";
import type { ManagerGoalMeasurement } from "./manager-goal-measurement";
import { managerQuestionAsksAboutCommitments, type ManagerCommitmentHealth } from "./manager-commitment-health";
import { assessManagerMemoryCapture } from "./manager-memory-capture";
import { deterministicManagerCoaching } from "./manager-coaching";
import { managerQuestionAsksAboutTeamLoad, type ManagerTeamLoad } from "./manager-team-load";
import { calibrateManagerChatResult, managerEvidenceAreaForQuestion, type ManagerEvidenceHealth } from "./manager-evidence-health";
import { managerQuestionAsksAboutWorkSequence, type ManagerWorkSequence } from "./manager-work-sequence";
import { managerQuestionAsksAboutGoalPath, type ManagerGoalPath } from "./manager-goal-path";
import { deterministicManagerGoalTarget, type ManagerGoalTargetAssessment } from "./manager-goal-target";
import { managerConversationRecommendationMatchesCurrent, type ManagerConversationContinuity } from "./manager-conversation-continuity";
import type { ManagerSubjectReference } from "./manager-subject-reference";
import type { ManagerProfileContextAction } from "./manager-context-capture";
import type { ManagerConversationTaskAction } from "./manager-task-capture";
import type { ManagerConversationTaskUpdateAction } from "./manager-task-update";
import type { ManagerConversationTaskAssignmentAction } from "./manager-task-assignment";
import type { ManagerConversationProjectAction } from "./manager-project-capture";
import type { ManagerConversationEventAction } from "./manager-event-capture";
import type { ManagerConversationEventAvailabilityAction } from "./manager-event-availability";
import { EVENT_LOGISTICS_POLICY_VERSION, type EventLogisticsAssessment, type PrepareEventLogisticsApprovalsAction } from "../operations/event-logistics";
import { applyManagerResponseAdaptation, managerResponseAdaptationPolicy, type ManagerResponseAdaptationPolicy } from "./manager-response-quality";
import { resolveManagerWriteClaim } from "./manager-write-claim";
import type { ManagerFollowThrough } from "./manager-follow-through";
import { managerLineupGuidance, managerQuestionAsksWhoIsAvailable } from "./manager-lineup-guidance";
import { managerPilotQuestion, recordedPilotDesk } from "./manager-pilot-desk";

const DAY_MS = 24 * 60 * 60 * 1000;

export type ManagerProposedAction = {
  type: "create_task";
  title: string;
  dueAt: string | null;
  initiativeId: string | null;
} | {
  type: "create_decision";
  workstream: ManagerWorkstream;
  title: string;
  context: string | null;
  options: { label: string; tradeoff: string }[];
} | {
  type: "generate_event_advance";
  eventId: string;
} | {
  type: "generate_project_plan";
  projectId: string;
} | {
  type: "remember_fact";
  sourceMessageId?: string;
  sourceMessageCreatedAt?: string;
  key: string;
  label: string;
  value: string;
} | {
  type: "assign_task";
  taskId: string;
  bandMemberId: string;
  checkInId: string | null;
  availability: "available" | "limited" | "unknown";
} | PrepareEventLogisticsApprovalsAction | ManagerProfileContextAction | ManagerConversationTaskAction | ManagerConversationTaskUpdateAction | ManagerConversationTaskAssignmentAction | ManagerConversationProjectAction | ManagerConversationEventAction | ManagerConversationEventAvailabilityAction;

export type ManagerRecommendationDraft = {
  stableKey: string;
  title: string;
  reason: string;
  nextAction: string;
  workstream: ManagerWorkstream;
  priority: "low" | "med" | "high";
  evidenceIds: string[];
  proposedAction: ManagerProposedAction | null;
};

export type ManagerBrief = {
  summary: string;
  today: ManagerRecommendationDraft[];
  thisWeek: ManagerRecommendationDraft[];
  decisionsNeeded: { title: string; explanation: string; evidenceIds: string[] }[];
  waitingOn: { title: string; dueAt: string | null; evidenceIds: string[] }[];
  risksAndOpportunities: { title: string; detail: string; confidence: number; evidenceIds: string[] }[];
};

export type ManagerFacts = {
  artist: { id: string; name: string };
  /** Band zone from Manager settings. Show dates in answers are read here; America/Chicago when unset. */
  timeZone?: string | null;
  /** Money record depth, so pay answers can say when data is thin and which past shows still need settling. */
  moneyRecord?: { finalizedSettlementCount: number; unsettled: UnsettledShowsHint | null };
  currentMemberId?: string | null;
  profile: {
    intakeCompletedAt: Date | null;
    decisionStyle: string;
    twelveMonthAmbition: string | null;
    educationTopics?: string[];
    homeCity?: string | null;
    homeRegion?: string | null;
    homeCountry?: string | null;
    genres?: string[];
  } | null;
  members: { id: string; name: string; roles?: string[]; instruments?: string[] }[];
  /** Recorded people who are deactivated. Only read when nobody is active, to tell "nobody recorded" from "everyone inactive". */
  inactivePeople?: number;
  goals: { id: string; title: string; workstream: ManagerWorkstream; status: string; deadline: Date | null; currentValue: number | null; targetValue: number | null; targetUnit?: string | null; targetDirection?: ManagerGoalTargetDirection; measurementKind?: string; createdAt?: Date; updatedAt?: Date }[];
  goalMeasurements: ManagerGoalMeasurement[];
  initiatives: { id: string; goalId: string | null; title: string; status: string; dueAt: Date | null }[];
  tasks: { id: string; title: string; status: string; dueAt: Date | null; updatedAt?: Date; initiativeId?: string | null; eventId?: string | null; ownerLabel?: string | null; bandMemberId?: string | null; blockedReason?: string | null; waitingOn?: string | null; deferralCount?: number; lastDeferredAt?: Date | null; prerequisites?: { prerequisiteTask: { id: string; title: string; status: string; dueAt: Date | null } }[]; dependents?: { task: { id: string; title: string; status: string; dueAt: Date | null } }[] }[];
  opportunities: { id: string; title: string; stage: string; updatedAt?: Date; targetDate: Date | null; venueId?: string | null; venueName?: string | null }[];
  bookingPackage?: {
    opportunityId: string;
    market: string | null;
    contacts: { fullName: string; email: string | null; phone: string | null }[];
    pressKitUrl?: string | null;
    liveVideoUrl?: string | null;
  } | null;
  events: {
    id: string;
    title: string;
    type: string;
    status: string;
    startsAt: Date | null;
    endsAt?: Date | null;
    timezone?: string | null;
    updatedAt?: Date;
    calendarEventId?: string | null;
    driveFolderUrl?: string | null;
    logisticsAssessment?: EventLogisticsAssessment | null;
    participants: { id?: string; response: string; bandMemberId: string; respondedAt?: Date | null }[];
    readiness?: ShowReadiness | null;
    dayOf?: EventDayOfView | null;
    guaranteeMinor?: number | null;
    currency?: string | null;
    venueName?: string | null;
    deals?: { id: string; status: string; offerAmountMinor?: number | null; currency?: string }[];
  }[];
  projects: { id: string; name: string; type?: string; status: string; dueAt: Date | null; updatedAt?: Date; readiness?: ProjectReadiness | null }[];
  deals: { id: string; title: string; status: string; expiresAt: Date | null; updatedAt?: Date }[];
  invoices: { id: string; number: string; status: string; currency: string; totalMinor: number; paidMinor: number; dueAt: Date | null; updatedAt?: Date }[];
  songs?: { id: string; title: string; active?: boolean; musicalKey?: string | null; sourceKey?: string | null }[];
  setlists?: { id: string; name: string; status: string; itemCount?: number; sourceKey?: string | null }[];
  decisions: { id: string; workstream: ManagerWorkstream; title: string; context: string | null; options: unknown; choice: string | null; rationale: string | null; expectedOutcome: string | null; needsFraming?: boolean; evidence: unknown; status: string; reviewAt: Date | null; decidedAt: Date | null; reviewOutcome?: string | null; reviewNote?: string | null; reviewedAt?: Date | null }[];
  approvals: { id: string; title: string; status: string; actionType: string; executionAttemptedAt?: Date | null; updatedAt: Date; reconciliations?: { outcome: string; createdAt: Date }[] }[];
  bookingReplies: { id: string; subject: string | null; fromName: string | null; fromEmail: string; processingStatus: string; receivedAt: Date }[];
  campaignRecipients: { id: string; opportunityId?: string | null; status: string; followUpDueAt: Date | null; followUpTaskId: string | null }[];
  prospects: { id: string; name: string; status: string; kind: string; city: string; updatedAt?: Date }[];
  settlements: { id: string; status: string; currency: string; grossMinor: number; expenseMinor: number; netMinor: number; updatedAt?: Date; event: { title: string } }[];
  outcomeReview?: ManagerOutcomeReview;
  contextHealth?: ManagerContextHealth;
  knowledgeHealth?: ManagerKnowledgeHealth;
  commitmentHealth?: ManagerCommitmentHealth;
  teamLoad?: ManagerTeamLoad;
  evidenceHealth?: ManagerEvidenceHealth;
  workSequence?: ManagerWorkSequence;
  goalPath?: ManagerGoalPath;
  followThrough?: ManagerFollowThrough;
  recommendationHistory: { id: string; stableKey: string; outcome: string; outcomeReason: string | null; outcomeAt: Date | null; updatedAt: Date; task: { status: string } | null; hasTrackedWork?: boolean; followThroughState?: string | null }[];
};

export type ManagerChatResult = {
  answer: string;
  citations: string[];
  recommendation: ManagerRecommendationDraft | null;
};

export type ManagerPlanHealth = {
  policyVersion: "manager_plan_health_v2";
  observedAt: string;
  forecast: false;
  score: number;
  status: "on_track" | "at_risk" | "off_track" | "needs_plan";
  summary: string;
  goals: {
    goalId: string;
    title: string;
    status: "on_track" | "at_risk" | "off_track" | "needs_measurement" | "target_reached";
    target: ManagerGoalTargetAssessment;
    progressRatio: number | null;
    completedTasks: number;
    openTasks: number;
    reasons: string[];
    evidenceIds: string[];
  }[];
  gaps: { code: string; detail: string; evidenceIds: string[] }[];
};

const DISMISSAL_COOLDOWN_MS = 7 * DAY_MS;
const COMPLETION_COOLDOWN_MS = 14 * DAY_MS;

export function managerRecommendationIsSuppressed(
  recommendation: ManagerRecommendationDraft,
  history: ManagerFacts["recommendationHistory"],
  now = new Date()
) {
  return history.some((prior) => {
    if (prior.stableKey !== recommendation.stableKey) return false;
    if (prior.hasTrackedWork && prior.followThroughState && prior.followThroughState !== "completed") return true;
    if (prior.outcome === "accepted" && prior.task && prior.task.status !== "done") return true;
    const outcomeAt = prior.outcomeAt ?? prior.updatedAt;
    const age = now.getTime() - outcomeAt.getTime();
    if ((prior.outcome === "completed" || prior.task?.status === "done") && age < COMPLETION_COOLDOWN_MS) return true;
    return prior.outcome === "dismissed" && age < DISMISSAL_COOLDOWN_MS;
  });
}

export function suppressRepeatedManagerAdvice(brief: ManagerBrief, history: ManagerFacts["recommendationHistory"], now = new Date()): ManagerBrief {
  const today = brief.today.filter((item) => !managerRecommendationIsSuppressed(item, history, now));
  const thisWeek = brief.thisWeek.filter((item) => !managerRecommendationIsSuppressed(item, history, now));
  const removed = today.length !== brief.today.length || thisWeek.length !== brief.thisWeek.length;
  return {
    ...brief,
    summary: removed && !today.length
      ? "Previously accepted, completed, or recently dismissed advice is hidden. No new manager action is pressing right now."
      : brief.summary,
    today,
    thisWeek
  };
}

export type ManagerPriorityFactor = {
  code: string;
  impact: number;
  detail: string;
};

export type ManagerPriorityRank = {
  stableKey: string;
  title: string;
  score: number;
  factors: ManagerPriorityFactor[];
};

export type ManagerPriorityTrace = {
  policyVersion: "manager_priority_v1";
  today: ManagerPriorityRank[];
  thisWeek: ManagerPriorityRank[];
  omittedToday: ManagerPriorityRank[];
  omittedThisWeek: ManagerPriorityRank[];
};

const PRIORITY_BASE = { high: 300, med: 200, low: 100 } as const;

function managerApprovalStage(
  approval: ManagerFacts["approvals"][number],
  observedAt: Date
): ApprovalLifecycleStage | null {
  return approvalLifecycleStage({
    status: approval.status,
    actionType: approval.actionType,
    executionAttemptedAt: approval.executionAttemptedAt ?? null,
    ...(approval.reconciliations
      ? { reconciliations: approval.reconciliations }
      : {})
  }, observedAt);
}

function recommendationRank(
  item: ManagerRecommendationDraft,
  facts: ManagerFacts,
  now: Date,
  originalIndex: number
) {
  const factors: ManagerPriorityFactor[] = [];
  const add = (code: string, impact: number, detail: string) => factors.push({ code, impact, detail });
  add(`declared_${item.priority}`, PRIORITY_BASE[item.priority], `${item.priority} declared priority`);
  const evidence = new Set(item.evidenceIds);

  const event = facts.events.find((row) => evidence.has(row.id));
  if (event?.startsAt) {
    const hoursUntil = (event.startsAt.getTime() - now.getTime()) / (60 * 60 * 1000);
    if (hoursUntil >= 0) {
      if (hoursUntil <= 24) add("show_within_24h", 140, "show starts within 24 hours");
      else if (hoursUntil <= 72) add("show_within_3d", 105, "show starts within three days");
      else if (hoursUntil <= 7 * 24) add("show_within_7d", 70, "show starts within seven days");
      else if (hoursUntil <= 21 * 24) add("show_within_21d", 30, "show starts within three weeks");
    }
    const unavailable = event.participants.filter((participant) => participant.response === "unavailable").length;
    if (unavailable) add("member_unavailable", 75, `${unavailable} unavailable member${unavailable === 1 ? "" : "s"}`);
    if (event.readiness?.status === "blocked") add("show_blocked", 80, "show readiness is blocked");
    else if (event.readiness?.status === "not_ready") add("show_not_ready", 55, "show is not ready");
    else if (event.readiness?.status === "attention") add("show_attention", 20, "show still needs attention");
    if ((event.dayOf?.overdueTaskCount ?? 0) > 0) add("day_of_overdue", 65, "day-of work is overdue");
  }

  const approval = facts.approvals.find((row) => evidence.has(row.id));
  const approvalStage = approval ? managerApprovalStage(approval, now) : null;
  if (approvalStage === "execution_unknown") add("approval_execution_unknown", 145, "a provider attempt has no final result and requires reconciliation");
  else if (approvalStage === "failed_needs_reconciliation") add("approval_failed", 120, "failed outside work requires reconciliation before replacement");
  else if (approvalStage === "approved_ready") add("approved_action_waiting", 100, "approved work is waiting for explicit execution");
  else if (approvalStage === "pending_decision") add("human_decision_waiting", 70, "a human decision is waiting");

  const reply = facts.bookingReplies.find((row) => evidence.has(row.id));
  if (reply) {
    const ageHours = Math.max(0, (now.getTime() - reply.receivedAt.getTime()) / (60 * 60 * 1000));
    if (ageHours <= 24) add("fresh_booking_reply", 90, "booking reply arrived within 24 hours");
    else if (ageHours <= 72) add("recent_booking_reply", 70, "booking reply arrived within three days");
    else add("unread_booking_reply", 45, "booking reply is unread");
  }

  const commitment = facts.commitmentHealth?.items.find((row) => evidence.has(row.taskId));
  if (commitment) {
    const weights = { blocked: 85, overdue: 75, repeatedly_deferred: 55, waiting: 45, unassigned: 35, due_soon: 25, unscheduled: 10, active: 0 } as const;
    const impact = weights[commitment.state];
    if (impact) add(`commitment_${commitment.state}`, impact, commitment.state.replaceAll("_", " "));
  }

  const invoice = facts.invoices.find((row) => evidence.has(row.id));
  if (invoice) {
    const balance = Math.max(0, invoice.totalMinor - invoice.paidMinor);
    if (describeTaskDueDate(invoice.dueAt, now)?.timing === "past") {
      const overdueDays = Math.max(1, Math.floor((now.getTime() - invoice.dueAt!.getTime()) / DAY_MS));
      add("invoice_overdue", 70 + Math.min(30, overdueDays), `invoice is ${overdueDays} day${overdueDays === 1 ? "" : "s"} overdue`);
    } else if (balance > 0) add("invoice_open_balance", 25, "invoice has an open balance");
  }

  const decision = facts.decisions.find((row) => evidence.has(row.id));
  if (decision?.status === "decided" && decision.reviewAt && decision.reviewAt <= now) add("decision_review_due", 50, "decision review is due");

  const recipient = facts.campaignRecipients.find((row) => evidence.has(row.id));
  if (recipient?.followUpDueAt && recipient.followUpDueAt < now) add("campaign_followup_overdue", 60, "booking follow-up is overdue");

  const project = facts.projects.find((row) => evidence.has(row.id));
  if (project) {
    if (project.dueAt && project.dueAt < now) add("project_overdue", 75, "project target date has passed");
    if (project.readiness?.status === "blocked") add("project_blocked", 70, "project is blocked");
    else if (project.readiness?.status === "off_track") add("project_off_track", 55, "project is off track");
    else if (project.readiness?.status === "at_risk") add("project_at_risk", 30, "project is at risk");
    else if (project.readiness?.status === "needs_plan") add("project_needs_plan", 25, "project has no milestone plan");
  }

  if (item.stableKey === "complete-intake") add("manager_setup_missing", 35, "manager setup is incomplete");
  if (item.stableKey.startsWith("context-")) add("context_can_wait", -60, "context improvement can wait behind active delivery pressure");
  if (item.stableKey === "knowledge-refresh") add(facts.knowledgeHealth?.status === "conflicted" ? "knowledge_conflict" : "knowledge_refresh_can_wait", facts.knowledgeHealth?.status === "conflicted" ? 45 : -45, facts.knowledgeHealth?.status === "conflicted" ? "authoritative band facts conflict" : "knowledge refresh can wait behind active delivery pressure");
  if (item.stableKey.startsWith("goal-measurement-")) add("goal_measurement_review", item.priority === "med" ? 10 : -35, item.priority === "med" ? "recorded progress is not fully supported by the selected source" : "progress reconciliation can wait behind active delivery pressure");
  if (item.stableKey === "weekly-focus") add("fallback_focus", -25, "fallback focus has no recorded urgency");
  if (item.evidenceIds.length) add("recorded_evidence", 5, "supported by BandDuder records");

  const score = factors.reduce((total, factor) => total + factor.impact, 0);
  return { item, score, originalIndex, factors };
}

export function rankManagerRecommendations(
  items: ManagerRecommendationDraft[],
  facts: ManagerFacts,
  now = new Date()
) {
  return items
    .map((item, index) => recommendationRank(item, facts, now, index))
    .sort((left, right) => right.score - left.score || left.originalIndex - right.originalIndex || left.item.stableKey.localeCompare(right.item.stableKey));
}

function mergeByKey<T>(base: T[], proposed: T[], key: (value: T) => string) {
  const merged = new Map(base.map((value) => [key(value), value]));
  for (const value of proposed) merged.set(key(value), value);
  return [...merged.values()];
}

function sameRecommendation(left: ManagerRecommendationDraft, right: ManagerRecommendationDraft) {
  if (left.stableKey === right.stableKey) return true;
  const leftPreparesLogistics = left.proposedAction?.type === "prepare_event_logistics_approvals";
  const rightPreparesLogistics = right.proposedAction?.type === "prepare_event_logistics_approvals";
  if (leftPreparesLogistics !== rightPreparesLogistics) return false;
  if (left.workstream !== right.workstream || !left.evidenceIds.length || !right.evidenceIds.length) return false;
  const rightEvidence = new Set(right.evidenceIds);
  return left.evidenceIds.some((id) => rightEvidence.has(id));
}

function mergeRecommendations(base: ManagerRecommendationDraft[], proposed: ManagerRecommendationDraft[]) {
  const merged = [...base];
  const priorityLevel = { low: 0, med: 1, high: 2 } as const;
  for (const value of proposed) {
    const existingIndex = merged.findIndex((candidate) => sameRecommendation(candidate, value));
    if (existingIndex === -1) merged.push(value);
    else {
      const existing = merged[existingIndex]!;
      merged[existingIndex] = {
        ...value,
        stableKey: existing.stableKey,
        workstream: existing.workstream,
        priority: priorityLevel[existing.priority] >= priorityLevel[value.priority] ? existing.priority : value.priority,
        evidenceIds: unique([...existing.evidenceIds, ...value.evidenceIds]).slice(0, 8),
        proposedAction: existing.proposedAction ?? value.proposedAction
      };
    }
  }
  return merged;
}

export function mergeManagerBriefCandidates(base: ManagerBrief, proposed: ManagerBrief): ManagerBrief {
  const today = mergeRecommendations(base.today, proposed.today);
  const thisWeek = mergeRecommendations(base.thisWeek, proposed.thisWeek).filter((item) => !today.some((todayItem) => sameRecommendation(todayItem, item)));
  const evidenceKey = (item: { title: string; evidenceIds: string[] }) => `${item.title.toLocaleLowerCase()}|${[...item.evidenceIds].sort().join(",")}`;
  return {
    summary: proposed.summary,
    today,
    thisWeek,
    decisionsNeeded: mergeByKey(base.decisionsNeeded, proposed.decisionsNeeded, evidenceKey),
    waitingOn: mergeByKey(base.waitingOn, proposed.waitingOn, evidenceKey),
    risksAndOpportunities: mergeByKey(base.risksAndOpportunities, proposed.risksAndOpportunities, evidenceKey)
  };
}

export function prioritizeManagerBrief(
  brief: ManagerBrief,
  facts: ManagerFacts,
  now = new Date()
): { brief: ManagerBrief; trace: ManagerPriorityTrace } {
  const todayRanks = rankManagerRecommendations(brief.today, facts, now);
  const weekRanks = rankManagerRecommendations(brief.thisWeek, facts, now);
  const today = todayRanks.slice(0, 5).map((rank) => rank.item);
  const thisWeek = weekRanks.slice(0, 10).map((rank) => rank.item);
  const asTrace = (rank: ReturnType<typeof recommendationRank>): ManagerPriorityRank => ({ stableKey: rank.item.stableKey, title: rank.item.title, score: rank.score, factors: rank.factors });
  return {
    brief: {
      ...brief,
      summary: today[0]
        ? `${facts.artist.name}'s first move is ${today[0].title.toLowerCase()}. ${today.length > 1 ? `${today.length - 1} other item${today.length === 2 ? "" : "s"} also need attention.` : "The rest of the board is currently stable."}`
        : `${facts.artist.name} has no urgent recorded work.`,
      today,
      thisWeek
    },
    trace: {
      policyVersion: "manager_priority_v1",
      today: todayRanks.slice(0, 5).map(asTrace),
      thisWeek: weekRanks.slice(0, 10).map(asTrace),
      omittedToday: todayRanks.slice(5).map(asTrace),
      omittedThisWeek: weekRanks.slice(10).map(asTrace)
    }
  };
}

function dueAt(daysFromNow: number, now: Date) {
  return new Date(now.getTime() + daysFromNow * DAY_MS).toISOString();
}

function money(minor: number, currency: string) {
  return `${currency} ${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function eventDate(value: Date | null) {
  if (!value) return "date not set";
  return value.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** A show or rehearsal start is a real instant: read it in the event's zone, else the band's (America/Chicago by default), never UTC. */
function showDate(event: { startsAt: Date | null; timezone?: string | null }, facts: Pick<ManagerFacts, "timeZone">) {
  const day = bandInstantDay(event.startsAt, facts.timeZone, event.timezone);
  return day ? bandShortDayLabel(day) : "date not set";
}

/** Deal statuses that carry a fee for a show, best first. Accepted is agreed; the rest are offered. */
const SHOW_PAY_DEAL_STATUSES = ["accepted", "negotiating", "proposed", "draft"];

type ManagerEvent = ManagerFacts["events"][number];

function recordedShowPay(event: ManagerEvent) {
  const deal = (event.deals ?? [])
    .filter((row) => row.offerAmountMinor != null && row.offerAmountMinor > 0 && SHOW_PAY_DEAL_STATUSES.includes(row.status))
    .sort((a, b) => SHOW_PAY_DEAL_STATUSES.indexOf(a.status) - SHOW_PAY_DEAL_STATUSES.indexOf(b.status) || a.id.localeCompare(b.id))[0];
  if (deal) return { amountMinor: deal.offerAmountMinor!, currency: deal.currency ?? event.currency ?? "USD", dealId: deal.id, agreed: deal.status === "accepted" };
  if (event.guaranteeMinor != null && event.guaranteeMinor > 0) return { amountMinor: event.guaranteeMinor, currency: event.currency ?? "USD", dealId: null, agreed: true };
  return null;
}

/** "What do we make on the next show?": pay questions about the next show, not schedule or setlist questions. */
export function managerQuestionAsksAboutShowPay(question: string) {
  const normalized = question.toLowerCase();
  // "Who's paying the sound guy for the next show?" is crew, not the band's take-home.
  const crewPay = /\bpaying\b[^?\n]{0,48}\bsound\s+(?:guy|person|engineer|tech)\b/.test(normalized);
  const bandPay = /\b(earn|earning|fee|guarantee|money|take[- ]home|gross|\$)\b/.test(normalized)
    || /\b(what|how\s+much)\b[^?]*\b(make|making|clear|clearing|pay|paid)\b/.test(normalized);
  if (crewPay && !bandPay) return false;
  // "Make" only counts as money with "what/how much ... make ... on/from/at"; "can everyone make the next show" is attendance.
  const moneyWord = /\b(earn|earning|pay|pays|paying|paid|fee|guarantee|money|take[- ]home|gross|\$)/.test(normalized)
    || /\b(what|how\s+much)\b[^?]*\b(make|making|clear|clearing)\b[^?]*\b(on|from|at|for)\s+(?:the\s+)?(next|upcoming|coming)\b/.test(normalized);
  return moneyWord && /\b(next|upcoming|coming)\s+(?:paid\s+)?(show|gig|date|booking|one)\b/.test(normalized);
}

/**
 * The next paid gig and its recorded figure. Rehearsals and other non-gig events
 * never answer a money question. The figure is the recorded guarantee or offered
 * fee, never the internal show forecast (SHOW_FORECAST_POLICY), and a thin
 * settlement record is called out with the shows still waiting to be settled.
 */
export function nextShowPayAnswer(facts: ManagerFacts, now: Date): ManagerChatResult {
  const gigs = facts.events
    .filter((event) => event.type === "gig" && (event.status === "confirmed" || event.status === "hold") && event.startsAt && event.startsAt.getTime() >= now.getTime())
    .sort((a, b) => a.startsAt!.getTime() - b.startsAt!.getTime() || a.id.localeCompare(b.id));
  const next = gigs[0] ?? null;
  const paid = gigs.find((event) => recordedShowPay(event)) ?? null;
  const settled = facts.moneyRecord?.finalizedSettlementCount ?? 0;
  const unsettled = facts.moneyRecord?.unsettled ?? null;
  const when = (event: ManagerEvent) => showDate(event, facts);
  const lines: string[] = [];
  const citations: string[] = [];
  if (!paid) {
    lines.push(next
      ? `The next show is ${next.title} on ${when(next)}, but no guarantee or deal fee is recorded for it, so I can't name a figure.`
      : "No upcoming show is on the calendar, so there is no pay to report.");
    if (next) citations.push(next.id);
    lines.push("Record the deal or guarantee on the show before counting on the money.");
  } else {
    const pay = recordedShowPay(paid)!;
    if (next && next.id !== paid.id) {
      lines.push(`The next show, ${next.title} on ${when(next)}, has no fee recorded.`);
      citations.push(next.id);
    }
    lines.push(`${next && next.id !== paid.id ? "The next paid show is" : "Next show:"} ${paid.title}${paid.venueName ? ` at ${paid.venueName}` : ""} on ${when(paid)}${paid.status === "hold" ? " (on hold, not confirmed)" : ""}. ${pay.agreed ? "Recorded guarantee" : "Offered fee (not yet accepted)"}: ${money(pay.amountMinor, pay.currency)}.`);
    lines.push("That is gross pay before expenses, commission, and splits.");
    citations.push(paid.id, ...(pay.dealId ? [pay.dealId] : []));
  }
  if (settled < SHOW_FORECAST_MIN_COMPARABLES) {
    lines.push(`Thin data: only ${settled} settled show${settled === 1 ? "" : "s"} on record, so there is no take-home history to check this against.`);
  }
  if (unsettled?.shows.length) {
    const first = unsettled.shows[0]!;
    const more = unsettled.total - 1;
    lines.push(`Settle ${first.title} (${bandShortDayLabel(first.date)})${more > 0 ? ` and ${more} other past show${more === 1 ? "" : "s"}` : ""} so the money record is complete.`);
    citations.push(...unsettled.shows.map((show) => show.eventId));
  }
  return { answer: lines.join(" "), citations: unique(citations).slice(0, 10), recommendation: null };
}

// Invoice due dates are calendar days, never payment deadlines inferred from a clock.
function invoiceIsUnpaid(invoice: ManagerFacts["invoices"][number]) {
  return !["void", "voided", "paid"].includes(invoice.status) && invoice.totalMinor > invoice.paidMinor;
}

function invoiceCalendarSummary(facts: ManagerFacts, now: Date) {
  const unpaid = facts.invoices.filter(invoiceIsUnpaid);
  const overdue = unpaid.filter((invoice) => describeTaskDueDate(invoice.dueAt, now)?.timing === "past");
  const next = unpaid.filter((invoice) => {
    const timing = describeTaskDueDate(invoice.dueAt, now)?.timing;
    return timing === "today" || timing === "upcoming";
  }).sort((a, b) => a.dueAt!.getTime() - b.dueAt!.getTime())[0];
  const undated = unpaid.filter((invoice) => !describeTaskDueDate(invoice.dueAt, now));
  const balances = new Map<string, number>();
  for (const invoice of unpaid) balances.set(invoice.currency, (balances.get(invoice.currency) ?? 0) + invoice.totalMinor - invoice.paidMinor);
  return unpaid.length
    ? `${unpaid.length} unpaid invoice${unpaid.length === 1 ? "" : "s"} total ${[...balances].map(([currency, total]) => money(total, currency)).join(" and ")}; ${overdue.length} overdue by recorded UTC calendar day. ${next ? `Next recorded due: ${next.number}, ${eventDate(next.dueAt)} (UTC calendar date${describeTaskDueDate(next.dueAt, now)?.timing === "today" ? ", today" : ""}).` : "No upcoming invoice due date is recorded."}${undated.length ? ` ${undated.length} unpaid invoice${undated.length === 1 ? " has" : "s have"} no recorded due date.` : ""}`
    : "No unpaid invoices are recorded.";
}

function eventIsToday(event: ManagerFacts["events"][number], now: Date) {
  if (!event.startsAt) return false;
  let zone = event.timezone || "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(now); } catch { zone = "UTC"; }
  const day = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" });
  return day.format(event.startsAt) === day.format(now);
}

function deskEvents(facts: ManagerFacts, now: Date, todayOnly = false) {
  return facts.events.filter((event) => !["completed", "cancelled"].includes(event.status) && event.startsAt &&
    (todayOnly ? eventIsToday(event, now) : event.startsAt >= now || eventIsToday(event, now) || Boolean(event.endsAt && event.endsAt >= now)))
    .sort((a, b) => a.startsAt!.getTime() - b.startsAt!.getTime());
}

function unique<T>(items: T[]) {
  return [...new Set(items)];
}

function decisionOptions(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const label = "label" in item && typeof item.label === "string" ? item.label : null;
    const tradeoff = "tradeoff" in item && typeof item.tradeoff === "string" ? item.tradeoff : null;
    return label && tradeoff ? [{ label, tradeoff }] : [];
  }).slice(0, 6);
}

const MISSING_TRADEOFF = "Not recorded yet. Add the real cost, benefit, or risk before choosing.";

function questionWorkstream(question: string): ManagerWorkstream {
  if (/\b(show|gig|book|booking|venue|festival|tour|market)\b/i.test(question)) return "live";
  if (/\b(release|single|album|ep|recording|distribution)\b/i.test(question)) return "releases";
  if (/\b(content|social|video|photo|post)\b/i.test(question)) return "content";
  if (/\b(fan|audience|mailing list|stream)\b/i.test(question)) return "audience";
  if (/\b(money|budget|pay|price|fee|business|contract)\b/i.test(question)) return "business";
  if (/\b(buyer|contact|promoter|relationship)\b/i.test(question)) return "relationships";
  return "band_operations";
}

function decisionDraftFromQuestion(question: string): ManagerRecommendationDraft | null {
  const trimmed = question.trim();
  const match = /^(?:should we|do we|would it be better to|is it better to|help us (?:choose|decide) between|(?:choose|decide) between)\s+(.{2,100}?)\s+or\s+(.{2,100}?)[?.!]*$/i.exec(trimmed);
  if (!match) return null;
  const clean = (value: string) => value.trim().replace(/^["“]|["”?.!]$/g, "").trim();
  const first = clean(match[1] ?? "");
  const second = clean(match[2] ?? "");
  if (!first || !second || first.toLocaleLowerCase() === second.toLocaleLowerCase()) return null;
  const title = trimmed.replace(/[?.!]+$/, "").slice(0, 200);
  const stable = title.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 56) || "band-choice";
  const workstream = questionWorkstream(trimmed);
  return {
    stableKey: `decision-draft-${stable}`,
    title: `Frame the decision: ${title}`.slice(0, 200),
    reason: "The conversation contains two real options, but the band has not recorded their tradeoffs or made a choice.",
    nextAction: "Add an open decision draft, correct the framing and tradeoffs, then choose only when the band is ready.",
    workstream,
    priority: "med",
    evidenceIds: [],
    proposedAction: {
      type: "create_decision",
      workstream,
      title,
      context: "Prepared from this conversation. Review every option and tradeoff before the band chooses.",
      options: [{ label: first, tradeoff: MISSING_TRADEOFF }, { label: second, tradeoff: MISSING_TRADEOFF }]
    }
  };
}

export function deterministicManagerPlanHealth(facts: ManagerFacts, now = new Date()): ManagerPlanHealth {
  const activeGoals = facts.goals.filter((goal) => goal.status === "active");
  if (!activeGoals.length) return {
    policyVersion: "manager_plan_health_v2",
    observedAt: now.toISOString(),
    forecast: false,
    score: 0,
    status: "needs_plan",
    summary: "There is no active goal to manage against yet.",
    goals: [],
    gaps: [{ code: "no_active_goal", detail: "Record at least one measurable active goal before judging whether the band is on track.", evidenceIds: [] }]
  };

  const gaps: ManagerPlanHealth["gaps"] = [];
  const goals = activeGoals.map((goal) => {
    const target = deterministicManagerGoalTarget(goal, now);
    const measurement = facts.goalMeasurements.find((item) => item.goalId === goal.id);
    const initiatives = facts.initiatives.filter((initiative) => initiative.goalId === goal.id && !["completed", "abandoned"].includes(initiative.status));
    const initiativeIds = new Set(initiatives.map((initiative) => initiative.id));
    const tasks = facts.tasks.filter((task) => task.initiativeId && initiativeIds.has(task.initiativeId));
    const completedTasks = tasks.filter((task) => task.status === "done").length;
    const openTasks = tasks.length - completedTasks;
    const blocked = initiatives.filter((initiative) => initiative.status === "blocked");
    const blockedTasks = tasks.filter((task) => task.status === "blocked");
    const overdueInitiatives = initiatives.filter((initiative) => initiative.status !== "completed" && initiative.dueAt && initiative.dueAt < now);
    const overdue = tasks.filter((task) => task.status !== "done" && task.dueAt && task.dueAt < now);
    const unassigned = tasks.filter((task) => task.status !== "done" && !task.ownerLabel?.trim());
    const deadlinePast = Boolean(goal.deadline && goal.deadline < now);
    const deadlineSoon = Boolean(goal.deadline && goal.deadline >= now && goal.deadline.getTime() - now.getTime() <= 7 * DAY_MS);
    const reasons: string[] = [];
    let status: ManagerPlanHealth["goals"][number]["status"] = "on_track";
    const measurementDrift = Boolean(measurement && !["manual", "in_sync"].includes(measurement.status));
    if (measurementDrift) {
      status = "needs_measurement";
      reasons.push(measurement!.summary);
    } else if (["not_configured", "current_unknown", "invalid"].includes(target.state)) {
      status = "needs_measurement";
      reasons.push(target.summary);
    } else if (target.state === "met" && target.finality === "final") {
      status = "target_reached";
      reasons.push(target.summary);
    } else if (deadlinePast && target.state !== "met") {
      status = "off_track";
      reasons.push("The goal deadline has passed without recorded completion.");
    } else if (blocked.length || blockedTasks.length || overdueInitiatives.length || overdue.length || unassigned.length || deadlineSoon || (!goal.deadline && target.direction !== "at_least")) {
      status = "at_risk";
      if (blocked.length) reasons.push(`${blocked.length} linked initiative${blocked.length === 1 ? " is" : "s are"} blocked.`);
      if (blockedTasks.length) reasons.push(`${blockedTasks.length} linked task${blockedTasks.length === 1 ? " is" : "s are"} blocked${blockedTasks[0]?.blockedReason ? `: ${blockedTasks[0].blockedReason}` : "."}`);
      if (overdueInitiatives.length) reasons.push(`${overdueInitiatives.length} linked initiative${overdueInitiatives.length === 1 ? " is" : "s are"} overdue.`);
      if (overdue.length) reasons.push(`${overdue.length} linked task${overdue.length === 1 ? " is" : "s are"} overdue.`);
      if (unassigned.length) reasons.push(`${unassigned.length} linked task${unassigned.length === 1 ? " needs" : "s need"} a real owner.`);
      if (deadlineSoon) reasons.push("The deadline is within seven days and the recorded target is not final yet.");
      if (!goal.deadline && target.direction !== "at_least") reasons.push("An at-most or exact target needs a deadline before its final result can be judged.");
    }
    if (!initiatives.length) {
      reasons.push("No active initiative is linked to this goal.");
      gaps.push({ code: "goal_without_initiative", detail: `“${goal.title}” has no active initiative.`, evidenceIds: [goal.id] });
      if (status === "on_track") status = "at_risk";
    } else if (!tasks.length) {
      reasons.push("The linked initiative has no assigned task.");
      gaps.push({ code: "initiative_without_task", detail: `“${goal.title}” has a plan but no linked task.`, evidenceIds: [goal.id, ...initiatives.map((initiative) => initiative.id)] });
      if (status === "on_track") status = "at_risk";
    }
    if (unassigned.length) gaps.push({ code: "task_without_owner", detail: `“${goal.title}” has ${unassigned.length} open task${unassigned.length === 1 ? "" : "s"} without an owner.`, evidenceIds: [goal.id, ...unassigned.map((task) => task.id)] });
    if (["not_configured", "current_unknown", "invalid"].includes(target.state)) gaps.push({ code: "goal_without_measurement", detail: `“${goal.title}” needs a finite target and current value.`, evidenceIds: [goal.id] });
    if (!goal.deadline) gaps.push({ code: "goal_without_deadline", detail: `“${goal.title}” has no deadline.`, evidenceIds: [goal.id] });
    if (!goal.deadline && target.direction !== "at_least") gaps.push({ code: "bounded_target_without_deadline", detail: `“${goal.title}” cannot finalize an at-most or exact target without a deadline.`, evidenceIds: [goal.id] });
    if (measurementDrift) {
      gaps.push({ code: "goal_measurement_drift", detail: `“${goal.title}” needs its recorded progress reconciled with ${measurement!.label.toLowerCase()}.`, evidenceIds: measurement!.evidenceIds.slice(0, 8) });
    }
    if (!reasons.length) reasons.push(`${target.summary} No linked contradiction, blocker, or overdue work is recorded; this is not a completion forecast.`);
    return { goalId: goal.id, title: goal.title, status, target, progressRatio: target.progressRatio, completedTasks, openTasks, reasons, evidenceIds: unique([goal.id, ...initiatives.map((initiative) => initiative.id), ...overdue.map((task) => task.id), ...(measurement?.evidenceIds ?? [])]) };
  });
  const weights = { on_track: 100, target_reached: 100, needs_measurement: 55, at_risk: 65, off_track: 15 } as const;
  const score = Math.round(goals.reduce((sum, goal) => sum + weights[goal.status], 0) / goals.length);
  const status: ManagerPlanHealth["status"] = goals.some((goal) => goal.status === "off_track") ? "off_track" : goals.some((goal) => goal.status === "at_risk" || goal.status === "needs_measurement") ? "at_risk" : "on_track";
  const summary = status === "on_track"
    ? `The active plan has no recorded contradiction or blocker${goals.some((goal) => goal.status === "target_reached") ? `; ${goals.filter((goal) => goal.status === "target_reached").length} target${goals.filter((goal) => goal.status === "target_reached").length === 1 ? " is" : "s are"} ready for review` : ""}. This is not a forecast of target completion.`
    : status === "off_track"
      ? "At least one active goal is past its deadline without recorded completion."
      : `${goals.filter((goal) => goal.status !== "on_track").length} active goal${goals.filter((goal) => goal.status !== "on_track").length === 1 ? " needs" : "s need"} attention or better measurement.`;
  return { policyVersion: "manager_plan_health_v2", observedAt: now.toISOString(), forecast: false, score, status, summary, goals, gaps };
}

export function deterministicManagerBriefCandidates(facts: ManagerFacts, now = new Date()): ManagerBrief {
  const today: ManagerRecommendationDraft[] = [];
  const thisWeek: ManagerRecommendationDraft[] = [];
  const addToday = (item: ManagerRecommendationDraft) => {
    if (!today.some((candidate) => candidate.stableKey === item.stableKey)) today.push(item);
  };
  const addWeek = (item: ManagerRecommendationDraft) => {
    if (!thisWeek.some((candidate) => candidate.stableKey === item.stableKey)) thisWeek.push(item);
  };

  if (!facts.profile?.intakeCompletedAt) {
    addToday({
      stableKey: "complete-intake",
      title: "Finish the manager setup",
      reason: "Your goals, lineup, constraints, and band type are needed before Duder can weigh tradeoffs well.",
      nextAction: "Complete the guided Manager setup.",
      workstream: "band_operations",
      priority: "high",
      evidenceIds: [],
      proposedAction: null
    });
  }

  const unreadReplies = facts.bookingReplies.filter((reply) => reply.processingStatus === "unread");
  if (unreadReplies[0]) {
    const reply = unreadReplies[0];
    addToday({
      stableKey: `booking-reply-${reply.id}`,
      title: `Review ${unreadReplies.length === 1 ? "a new booking reply" : `${unreadReplies.length} new booking replies`}`,
      reason: `${reply.fromName ?? reply.fromEmail} replied${reply.subject ? ` about “${reply.subject}”` : ""}. A timely, reviewed response protects the opportunity.`,
      nextAction: "Open Booking inbox, verify the reply, and prepare the next response for approval.",
      workstream: "relationships",
      priority: "high",
      evidenceIds: unreadReplies.slice(0, 8).map((item) => item.id),
      proposedAction: null
    });
  }

  const overdueTasks = facts.tasks.filter((task) => task.status !== "done" && task.dueAt && task.dueAt < now);
  const commitment = facts.commitmentHealth?.items[0];
  const commitmentSequence = commitment ? facts.workSequence?.items.find((item) => item.taskId === commitment.taskId) : null;
  const prerequisiteUnlocker = commitment && commitmentSequence?.state === "waiting_on_prerequisites"
    ? facts.workSequence?.readyNow.find((item) => item.unlocksTaskIds.includes(commitment.taskId))
    : null;
  if (commitment && prerequisiteUnlocker) {
    const item: ManagerRecommendationDraft = {
      stableKey: `work-sequence-${prerequisiteUnlocker.taskId}`,
      title: `Finish ${prerequisiteUnlocker.title} first`,
      reason: `“${commitment.title}” is not actionable until its recorded prerequisite is complete. ${prerequisiteUnlocker.reason}`,
      nextAction: `Open Tasks and advance “${prerequisiteUnlocker.title}” before recommitting the downstream work.`,
      workstream: "band_operations",
      priority: commitment.severity === "high" ? "high" : "med",
      evidenceIds: unique([commitment.taskId, ...prerequisiteUnlocker.evidenceIds]).slice(0, 8),
      proposedAction: null
    };
    if (commitment.severity === "high") addToday(item); else addWeek(item);
  } else if (commitment && commitment.state !== "active" && commitmentSequence?.state !== "waiting_on_prerequisites") {
    const assignment = commitment.state === "unassigned" ? facts.teamLoad?.suggestions.find((suggestion) => suggestion.taskId === commitment.taskId) : null;
    const item = {
      stableKey: `commitment-${commitment.state}-${commitment.taskId}`,
      title: commitment.state === "blocked" ? `Unblock ${commitment.title}` : commitment.state === "overdue" ? `Recommit ${commitment.title}` : commitment.state === "repeatedly_deferred" ? `Re-scope ${commitment.title}` : commitment.state === "waiting" ? `Close the wait on ${commitment.title}` : commitment.state === "unassigned" ? `Assign ${commitment.title}` : `Make ${commitment.title} credible`,
      reason: commitment.reasons.join(" "),
      nextAction: facts.commitmentHealth!.nextAction,
      workstream: "band_operations" as const,
      priority: commitment.severity === "high" ? "high" as const : "med" as const,
      evidenceIds: assignment ? [commitment.taskId, assignment.memberId] : [commitment.taskId],
      proposedAction: assignment ? { type: "assign_task" as const, taskId: assignment.taskId, bandMemberId: assignment.memberId, checkInId: assignment.checkInId, availability: assignment.availability } : null
    };
    if (commitment.severity === "high") addToday(item); else addWeek(item);
  } else if (!facts.commitmentHealth && overdueTasks[0]) {
    addToday({
      stableKey: "overdue-work",
      title: `Clear ${overdueTasks.length} overdue task${overdueTasks.length === 1 ? "" : "s"}`,
      reason: "Old commitments hide delivery risk and make the band's real capacity hard to judge.",
      nextAction: `Start with “${overdueTasks[0].title}”; finish it, reschedule it, or mark the blocker.`,
      workstream: "band_operations",
      priority: "high",
      evidenceIds: overdueTasks.slice(0, 8).map((task) => task.id),
      proposedAction: null
    });
  }

  const approvalWork = facts.approvals.flatMap((approval) => {
    const stage = managerApprovalStage(approval, now);
    return stage === "execution_unknown" ||
      stage === "failed_needs_reconciliation" ||
      stage === "approved_ready" ||
      stage === "pending_decision"
      ? [{ approval, stage }]
      : [];
  }).sort((left, right) => {
    const priority: Partial<Record<ApprovalLifecycleStage, number>> = {
      execution_unknown: 0,
      failed_needs_reconciliation: 1,
      approved_ready: 2,
      pending_decision: 3
    };
    return priority[left.stage]! - priority[right.stage]! || left.approval.updatedAt.getTime() - right.approval.updatedAt.getTime();
  });
  if (approvalWork[0]) {
    const { approval, stage } = approvalWork[0];
    const executionUnknown = stage === "execution_unknown";
    const failed = stage === "failed_needs_reconciliation";
    const ready = stage === "approved_ready";
    addToday({
      stableKey: `approval-${approval.id}`,
      title: executionUnknown ? `Reconcile uncertain execution: ${approval.title}` : failed ? `Reconcile failed work: ${approval.title}` : ready ? `Execute approved work: ${approval.title}` : `Review approval: ${approval.title}`,
      reason: executionUnknown ? "An execution attempt was recorded without a final result. Retrying could duplicate an outside action." : failed ? "The outside action failed or ended ambiguously. A replacement must not be prepared until the saved result is reviewed." : ready ? "A band-approved executable action is ready, but it still requires a separate human execution step." : "External work is waiting for a human decision.",
      nextAction: executionUnknown || failed ? "Open Approvals, verify the provider and delivery history, and do not retry this request automatically." : "Open Approvals, inspect the exact payload, and approve, reject, or execute it there.",
      workstream: "band_operations",
      priority: "high",
      evidenceIds: [approval.id],
      proposedAction: null
    });
  }

  const dueDecisionReview = facts.decisions.find((decision) => decision.status === "decided" && decision.reviewAt && decision.reviewAt <= now);
  if (dueDecisionReview) {
    addToday({
      stableKey: `decision-review-${dueDecisionReview.id}`,
      title: `Review the result of “${dueDecisionReview.title}”`,
      reason: `The band chose “${dueDecisionReview.choice}”${dueDecisionReview.expectedOutcome ? ` expecting ${dueDecisionReview.expectedOutcome.toLowerCase()}` : ""}. The review date has arrived, so the result should be recorded before this lesson gets lost.`,
      nextAction: "Open Manager decisions, compare the actual result with the expected result, and record what the band learned.",
      workstream: dueDecisionReview.workstream,
      priority: "med",
      evidenceIds: [dueDecisionReview.id],
      proposedAction: null
    });
  }

  const contextGap = facts.contextHealth?.gaps[0];
  if (contextGap && facts.profile?.intakeCompletedAt) {
    const item: ManagerRecommendationDraft = {
      stableKey: `context-${contextGap.code}`,
      title: "Give the Manager one missing band fact",
      reason: `${facts.contextHealth!.summary} The first unanswered question is: ${contextGap.question}`,
      nextAction: "Open Band context in Manager and record the band's real answer.",
      workstream: contextGap.section === "business" ? "business" : contextGap.section === "people" ? "band_operations" : "band_operations",
      priority: contextGap.importance === "high" ? "med" : "low",
      evidenceIds: facts.contextHealth!.evidenceIds.slice(0, 8),
      proposedAction: null
    };
    if (facts.contextHealth!.status === "thin") addToday(item); else addWeek(item);
  }

  if (facts.profile?.intakeCompletedAt && facts.knowledgeHealth && facts.knowledgeHealth.status !== "healthy") {
    const conflicted = facts.knowledgeHealth.status === "conflicted";
    const item: ManagerRecommendationDraft = {
      stableKey: "knowledge-refresh",
      title: conflicted ? "Resolve conflicting band knowledge" : "Refresh an aging band fact",
      reason: facts.knowledgeHealth.summary,
      nextAction: facts.knowledgeHealth.nextAction,
      workstream: "band_operations",
      priority: conflicted ? "med" : "low",
      evidenceIds: facts.knowledgeHealth.evidenceIds.slice(0, 8),
      proposedAction: null
    };
    if (conflicted) addToday(item); else addWeek(item);
  }

  const upcomingEvent = facts.events.find((event) => event.startsAt && event.startsAt >= now && event.startsAt.getTime() <= now.getTime() + 21 * DAY_MS);
  if (upcomingEvent) {
    const responses = new Map(upcomingEvent.participants.map((participant) => [participant.bandMemberId, participant.response]));
    const unavailable = upcomingEvent.participants.filter((participant) => participant.response === "unavailable").length;
    const unresolved = facts.members.filter((member) => !responses.has(member.id) || ["unknown", "tentative"].includes(responses.get(member.id) ?? "unknown")).length;
    const availabilitySummary = unavailable > 0
      ? `${unavailable} member${unavailable === 1 ? " is" : "s are"} unavailable.`
      : unresolved > 0
        ? `${unresolved} member response${unresolved === 1 ? " is" : "s are"} still unresolved.`
        : "Availability is clear; logistics still need a final pass.";
    const showDay = upcomingEvent.dayOf && upcomingEvent.startsAt && upcomingEvent.startsAt.getTime() <= now.getTime() + DAY_MS;
    addToday({
      stableKey: `event-${upcomingEvent.id}`,
      title: showDay ? `Run ${upcomingEvent.title} day-of` : upcomingEvent.readiness?.status === "ready" ? `Keep ${upcomingEvent.title} show-ready` : `Get ${upcomingEvent.title} show-ready`,
      reason: showDay ? `${upcomingEvent.dayOf!.headline} ${upcomingEvent.readiness?.headline ?? availabilitySummary}` : upcomingEvent.readiness ? `${showDate(upcomingEvent, facts)} is within three weeks. ${upcomingEvent.readiness.headline} Confidence is ${upcomingEvent.readiness.confidenceLabel}.` : `${showDate(upcomingEvent, facts)} is within three weeks. ${availabilitySummary}`,
      nextAction: showDay ? upcomingEvent.dayOf!.nextAction : upcomingEvent.readiness?.nextAction ?? "Open Band operations and review availability, schedule, contacts, payment terms, and the advance checklist.",
      workstream: "live",
      priority: showDay || upcomingEvent.readiness ? (["blocked", "not_ready"].includes(upcomingEvent.readiness?.status ?? "") || (upcomingEvent.dayOf?.overdueTaskCount ?? 0) > 0 ? "high" : "med") : unavailable > 0 || unresolved > 0 ? "high" : "med",
      evidenceIds: (showDay ? upcomingEvent.dayOf?.evidenceIds : upcomingEvent.readiness?.evidenceIds)?.slice(0, 8) ?? [upcomingEvent.id],
      proposedAction: !showDay && upcomingEvent.startsAt && upcomingEvent.readiness?.gaps.some((gap) => gap.code === "advance_missing")
        ? { type: "generate_event_advance", eventId: upcomingEvent.id }
        : null
    });
  }

  const upcomingLogisticsEvents = facts.events.filter((event) =>
    event.type === "gig" &&
    event.startsAt &&
    event.startsAt >= now &&
    event.startsAt.getTime() <= now.getTime() + 21 * DAY_MS
  );
  for (const event of upcomingLogisticsEvents) {
    if (!event.startsAt) continue;
    const logistics = event.logisticsAssessment;
    const logisticsApprovalIsWaiting = logistics
      ? Object.values(logistics.channels).some((channel) => channel.state === "pending" || channel.state === "approved")
      : false;
    if (!logistics?.eligible || logistics.complete || logisticsApprovalIsWaiting || !logistics.preparableChannels.length) continue;
    const channelNames = logistics.preparableChannels.map((channel) => channel === "calendar" ? "Calendar hold" : "Drive folder");
    addWeek({
      stableKey: `event-logistics-${event.id}-${logistics.eventFingerprint.slice(0, 20)}`,
      title: `Prepare ${event.title} logistics`,
      reason: `${channelNames.join(" and ")} ${channelNames.length === 1 ? "is" : "are"} not connected to this confirmed show yet.`,
      nextAction: `Accept this recommendation to prepare ${channelNames.length === 1 ? "the" : "separate"} ${channelNames.join(" and ")} approval${channelNames.length === 1 ? "" : "s"}. Nothing is written to Google until a band member approves and executes ${channelNames.length === 1 ? "it" : "each request"}.`,
      workstream: "live",
      priority: event.startsAt.getTime() <= now.getTime() + 7 * DAY_MS ? "high" : "med",
      evidenceIds: [event.id, ...logistics.sourceApprovalIds].slice(0, 8),
      proposedAction: {
        type: "prepare_event_logistics_approvals",
        policyVersion: EVENT_LOGISTICS_POLICY_VERSION,
        eventId: event.id,
        eventFingerprint: logistics.eventFingerprint,
        channels: logistics.preparableChannels,
        retryChannels: []
      }
    });
  }

  const unpaidInvoices = facts.invoices.filter(invoiceIsUnpaid);
  const overdueInvoices = unpaidInvoices.filter((invoice) => describeTaskDueDate(invoice.dueAt, now)?.timing === "past");
  const invoice = overdueInvoices[0] ?? unpaidInvoices[0];
  if (invoice) {
    const balance = invoice.totalMinor - invoice.paidMinor;
    addToday({
      stableKey: `invoice-${invoice.id}`,
      title: `${describeTaskDueDate(invoice.dueAt, now)?.timing === "past" ? "Collect overdue" : "Track"} invoice ${invoice.number}`,
      reason: `${money(balance, invoice.currency)} remains unpaid${invoice.dueAt ? `; the recorded due date is ${eventDate(invoice.dueAt)}` : " and no due date is recorded"}.`,
      nextAction: "Verify whether payment arrived, then prepare a reviewed reminder if it is still outstanding.",
      workstream: "business",
      priority: describeTaskDueDate(invoice.dueAt, now)?.timing === "past" ? "high" : "med",
      evidenceIds: [invoice.id],
      proposedAction: {
        type: "create_task",
        title: `Follow up on invoice ${invoice.number}`,
        dueAt: dueAt(1, now),
        initiativeId: null
      }
    });
  }

  const overdueFollowUps = facts.campaignRecipients.filter((recipient) => describeTaskDueDate(recipient.followUpDueAt, now)?.timing === "past" && ["drafted", "sent"].includes(recipient.status));
  if (overdueFollowUps[0] && !overdueTasks.some((task) => task.id === overdueFollowUps[0]?.followUpTaskId)) {
    addToday({
      stableKey: "campaign-follow-ups",
      title: `Handle ${overdueFollowUps.length} overdue booking follow-up${overdueFollowUps.length === 1 ? "" : "s"}`,
      reason: "These prospects have passed their planned follow-up date without a recorded outcome.",
      nextAction: "Review each recipient and prepare any message through the approval flow.",
      workstream: "relationships",
      priority: "high",
      evidenceIds: overdueFollowUps.slice(0, 8).map((recipient) => recipient.id),
      proposedAction: null
    });
  }

  const outcomeAttention = facts.outcomeReview?.attention[0];
  if (outcomeAttention && outcomeAttention.code !== "no_recorded_outcomes") {
    addWeek({
      stableKey: `outcome-${outcomeAttention.code}`,
      title: outcomeAttention.title,
      reason: facts.outcomeReview!.headline,
      nextAction: outcomeAttention.detail,
      workstream: outcomeAttention.code === "settlement_incomplete" || outcomeAttention.code === "event_invoice_open" ? "business" : "live",
      priority: outcomeAttention.code === "event_invoice_open" ? "high" : "med",
      evidenceIds: outcomeAttention.evidenceIds.slice(0, 8),
      proposedAction: null
    });
  }

  const projectAttention = facts.projects.find((project) => ["blocked", "off_track"].includes(project.readiness?.status ?? ""))
    ?? facts.projects.find((project) => ["needs_plan", "at_risk"].includes(project.readiness?.status ?? ""))
    ?? facts.projects.find((project) => project.dueAt && project.dueAt < now);
  if (projectAttention) {
    const projectWorkstream: ManagerWorkstream = projectAttention.type === "release" ? "releases" : projectAttention.type === "content_campaign" ? "content" : "band_operations";
    addWeek({
      stableKey: `project-${projectAttention.id}`,
      title: projectAttention.readiness?.status === "needs_plan" ? `Build the plan for ${projectAttention.name}` : `Move ${projectAttention.name}`,
      reason: projectAttention.readiness?.headline ?? `Its recorded due date was ${eventDate(projectAttention.dueAt)}, so the current plan is no longer credible.`,
      nextAction: projectAttention.readiness?.nextAction ?? "Choose a new milestone, owner, and date or deliberately pause the project.",
      workstream: projectWorkstream,
      priority: ["blocked", "off_track"].includes(projectAttention.readiness?.status ?? "") || Boolean(projectAttention.dueAt && projectAttention.dueAt < now) ? "high" : "med",
      evidenceIds: projectAttention.readiness?.evidenceIds.slice(0, 8) ?? [projectAttention.id],
      proposedAction: projectAttention.readiness?.status === "needs_plan" && projectAttention.dueAt
        ? { type: "generate_project_plan", projectId: projectAttention.id }
        : null
    });
  }

  const qualifiedProspects = facts.prospects.filter((prospect) => prospect.status === "qualified");
  if (qualifiedProspects.length) {
    addWeek({
      stableKey: "qualified-prospects",
      title: `Move ${qualifiedProspects.length} qualified booking prospect${qualifiedProspects.length === 1 ? "" : "s"}`,
      reason: "Qualified leads only become useful when they have a contact, a concrete pitch, and a next date.",
      nextAction: `Start with ${qualifiedProspects[0]?.name} in ${qualifiedProspects[0]?.city}.`,
      workstream: "live",
      priority: "med",
      evidenceIds: qualifiedProspects.slice(0, 8).map((prospect) => prospect.id),
      proposedAction: { type: "create_task", title: `Advance ${qualifiedProspects[0]?.name}`, dueAt: dueAt(3, now), initiativeId: null }
    });
  }

  const measurementDrift = facts.goalMeasurements.find((measurement) => !["manual", "in_sync"].includes(measurement.status));
  if (measurementDrift) {
    addWeek({
      stableKey: `goal-measurement-${measurementDrift.goalId}`,
      title: `Reconcile progress for ${measurementDrift.goalTitle}`,
      reason: measurementDrift.summary,
      nextAction: measurementDrift.nextAction,
      workstream: facts.goals.find((goal) => goal.id === measurementDrift.goalId)?.workstream ?? "band_operations",
      priority: measurementDrift.status === "recorded_ahead" ? "med" : "low",
      evidenceIds: measurementDrift.evidenceIds.slice(0, 8),
      proposedAction: null
    });
  }

  const goal = facts.goals.find((candidate) => candidate.status === "active");
  for (const goalPath of facts.goalPath?.goals.slice(0, 6) ?? []) {
    const initiativeId = goalPath.status === "missing_task" ? goalPath.initiativeIds[0] ?? null : null;
    const futureDateBounds = [
      new Date(now.getTime() + 7 * DAY_MS),
      ...(goalPath.deadline ? [new Date(goalPath.deadline)] : []),
      ...facts.initiatives.filter((initiative) => goalPath.initiativeIds.includes(initiative.id) && initiative.dueAt).map((initiative) => initiative.dueAt!)
    ].filter((date) => date > now);
    const suggestedDueAt = futureDateBounds.length ? new Date(Math.min(...futureDateBounds.map((date) => date.getTime()))).toISOString() : null;
    const proposedAction = initiativeId
      ? { type: "create_task" as const, title: `Next measurable step for ${goalPath.goalTitle}`, dueAt: suggestedDueAt, initiativeId }
      : null;
    addWeek({
      stableKey: `goal-path-${goalPath.goalId}-${goalPath.status}`,
      title: goalPath.nextTask ? `Advance ${goalPath.nextTask.title}` : goalPath.status === "target_reached" ? `Review ${goalPath.goalTitle}` : goalPath.status === "target_monitoring" ? `Keep measuring ${goalPath.goalTitle}` : `Repair the path to ${goalPath.goalTitle}`,
      reason: goalPath.reason,
      nextAction: goalPath.nextAction,
      workstream: goalPath.workstream,
      priority: ["blocked", "conflicted"].includes(goalPath.status) ? "high" : goalPath.status === "target_monitoring" ? "low" : "med",
      evidenceIds: goalPath.evidenceIds.slice(0, 8),
      proposedAction
    });
  }

  if (!today.length) {
    const plannedTask = facts.tasks
      .filter((task) => task.status !== "done" && task.initiativeId)
      .sort((a, b) => (a.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER))[0];
    const plannedInitiative = plannedTask?.initiativeId ? facts.initiatives.find((initiative) => initiative.id === plannedTask.initiativeId) : null;
    const plannedGoal = plannedInitiative?.goalId ? facts.goals.find((candidate) => candidate.id === plannedInitiative.goalId) : null;
    addToday(plannedTask ? {
      stableKey: `planned-task-${plannedTask.id}`,
      title: `Move the 90-day plan: ${plannedTask.title}`,
      reason: `${plannedGoal ? `This advances “${plannedGoal.title}”. ` : ""}No more urgent recorded work is ahead of it.`,
      nextAction: "Open Tasks, assign a real owner if needed, and finish or deliberately reschedule this step.",
      workstream: plannedGoal?.workstream ?? "band_operations",
      priority: "med",
      evidenceIds: unique([plannedTask.id, ...(plannedInitiative ? [plannedInitiative.id] : []), ...(plannedGoal ? [plannedGoal.id] : [])]),
      proposedAction: null
    } : {
      stableKey: "weekly-focus",
      title: "Choose one meaningful outcome for today",
      reason: "No urgent operational gap is visible in BandDuder right now.",
      nextAction: goal ? `Advance “${goal.title}” before opening new work.` : "Record one measurable 90-day goal, then define its next action.",
      workstream: goal?.workstream ?? "band_operations",
      priority: "low",
      evidenceIds: goal ? [goal.id] : [],
      proposedAction: null
    });
  }

  const approvalStages = facts.approvals.map((approval) => ({
    approval,
    stage: managerApprovalStage(approval, now)
  }));
  const openApprovals = approvalStages.filter((item) => item.stage === "pending_decision").map((item) => item.approval);
  const readyApprovals = approvalStages.filter((item) => item.stage === "approved_ready").map((item) => item.approval);
  const inProgressApprovals = approvalStages.filter((item) => item.stage === "execution_in_progress").map((item) => item.approval);
  const reconciliationApprovals = approvalStages.filter((item) => item.stage === "execution_unknown" || item.stage === "failed_needs_reconciliation");
  const proposedDeals = facts.deals.filter((deal) => deal.status === "proposed" || deal.status === "negotiating");
  const availabilityConflicts = facts.events.filter((event) => event.participants.some((participant) => participant.response === "unavailable"));
  const readinessRisks = facts.events.filter((event) => event.readiness && event.readiness.status !== "ready");
  const activeOpportunities = facts.opportunities.filter((opportunity) => opportunity.stage !== "closed");
  const followThroughItems = facts.followThrough?.items ?? [];
  const followThroughDecisions = followThroughItems
    .filter((item) => item.state === "needs_action" && ["decision_needed", "awaiting_approval", "awaiting_execution", "needs_tracking"].includes(item.stage))
    .map((item) => ({ title: item.title, explanation: `${item.status}. ${item.nextAction}`, evidenceIds: unique([item.recommendationId, item.target.id]) }));
  const followThroughWaiting = followThroughItems
    .filter((item) => item.stage === "waiting_external")
    .map((item) => ({ title: `${item.title} - ${item.status}`, dueAt: item.dates.dueAt, evidenceIds: unique([item.recommendationId, item.target.id]) }));
  const followThroughRisks = followThroughItems
    .filter((item) => item.state === "blocked")
    .map((item) => ({ title: `Follow-through blocked: ${item.title}`, detail: `${item.detail} ${item.nextAction}`, confidence: 1, evidenceIds: unique([item.recommendationId, item.target.id]) }));
  const followThroughDecisionTargetIds = new Set(followThroughItems
    .filter((item) => item.state === "needs_action" && ["decision_needed", "awaiting_approval", "awaiting_execution", "needs_tracking"].includes(item.stage))
    .map((item) => item.target.id));
  const followThroughWaitingTargetIds = new Set(followThroughItems
    .filter((item) => item.stage === "waiting_external")
    .map((item) => item.target.id));
  const followThroughBlockedTargetIds = new Set(followThroughItems
    .filter((item) => item.state === "blocked")
    .map((item) => item.target.id));

  return {
    summary: today[0]
      ? `${facts.artist.name}'s first move is ${today[0].title.toLowerCase()}. ${today.length > 1 ? `${today.length - 1} other item${today.length === 2 ? "" : "s"} also need attention.` : "The rest of the board is currently stable."}`
      : `${facts.artist.name} has no urgent recorded work.`,
    today,
    thisWeek,
    decisionsNeeded: [
      ...followThroughDecisions,
      ...facts.decisions.filter((decision) => decision.status === "open" && !followThroughDecisionTargetIds.has(decision.id)).map((decision) => ({ title: decision.title, explanation: decision.context ?? "A recorded decision is waiting for a choice.", evidenceIds: [decision.id] })),
      ...facts.decisions.filter((decision) => decision.status === "decided" && decision.reviewAt && decision.reviewAt <= now && !followThroughDecisionTargetIds.has(decision.id)).map((decision) => ({ title: `Review: ${decision.title}`, explanation: `The recorded choice was “${decision.choice}”. Compare the actual result with ${decision.expectedOutcome ? `the expected result: ${decision.expectedOutcome}` : "what the band expected"}.`, evidenceIds: [decision.id] })),
      ...openApprovals.filter((approval) => !followThroughDecisionTargetIds.has(approval.id)).map((approval) => ({ title: approval.title, explanation: `This ${approval.actionType.replaceAll("_", " ")} is waiting for human approval.`, evidenceIds: [approval.id] })),
      ...readyApprovals.filter((approval) => !followThroughDecisionTargetIds.has(approval.id)).map((approval) => ({ title: `Execute: ${approval.title}`, explanation: `This approved ${approval.actionType.replaceAll("_", " ")} still requires a separate human execution step.`, evidenceIds: [approval.id] }))
    ].slice(0, 8),
    waitingOn: [
      ...followThroughWaiting,
      ...inProgressApprovals.map((approval) => ({
        title: `${approval.title} - provider execution in progress`,
        dueAt: null,
        evidenceIds: [approval.id]
      })),
      ...(facts.workSequence?.waiting.filter((item) => item.state === "waiting_on_prerequisites" && !followThroughWaitingTargetIds.has(item.taskId)).map((item) => ({ title: `${item.title} - ${item.reason}`, dueAt: item.dueAt, evidenceIds: item.evidenceIds.slice(0, 8) })) ?? []),
      ...(facts.commitmentHealth?.items.filter((item) => item.waitingOn && !followThroughWaitingTargetIds.has(item.taskId)).map((item) => ({ title: `${item.title} - waiting on ${item.waitingOn}`, dueAt: item.dueAt, evidenceIds: [item.taskId] })) ?? []),
      ...proposedDeals.map((deal) => ({ title: deal.title, dueAt: deal.expiresAt?.toISOString() ?? null, evidenceIds: [deal.id] })),
      ...facts.campaignRecipients.filter((recipient) => recipient.status === "sent").map((recipient) => ({ title: "Booking outreach awaiting reply", dueAt: recipient.followUpDueAt?.toISOString() ?? null, evidenceIds: [recipient.id] }))
    ].slice(0, 10),
    risksAndOpportunities: [
      ...followThroughRisks,
      ...reconciliationApprovals.filter((item) => !followThroughBlockedTargetIds.has(item.approval.id)).map(({ approval, stage }) => ({ title: stage === "execution_unknown" ? `Execution outcome unknown: ${approval.title}` : `Approval failed: ${approval.title}`, detail: stage === "execution_unknown" ? "A provider attempt was claimed without a final result. Verify the outside system; BandDuder will not retry it automatically." : "Review the saved provider and delivery result before preparing any replacement request. BandDuder will not retry this approval.", confidence: 1, evidenceIds: [approval.id] })),
      ...(facts.knowledgeHealth && facts.knowledgeHealth.status !== "healthy" ? [{ title: facts.knowledgeHealth.status === "conflicted" ? "Conflicting manager knowledge" : "Band knowledge needs review", detail: facts.knowledgeHealth.summary, confidence: 1, evidenceIds: facts.knowledgeHealth.evidenceIds.slice(0, 8) }] : []),
      ...(facts.evidenceHealth && facts.evidenceHealth.status !== "strong" ? [{ title: "Operating evidence needs confirmation", detail: facts.evidenceHealth.summary, confidence: facts.evidenceHealth.confidence, evidenceIds: facts.evidenceHealth.evidenceIds.slice(0, 8) }] : []),
      ...(availabilityConflicts.length ? [{ title: "Member availability conflict", detail: `${availabilityConflicts.length} upcoming event${availabilityConflicts.length === 1 ? " has" : "s have"} an unavailable participant.`, confidence: 1, evidenceIds: availabilityConflicts.slice(0, 8).map((event) => event.id) }] : []),
      ...(readinessRisks.length ? [{ title: "Show readiness gaps", detail: `${readinessRisks.length} upcoming show${readinessRisks.length === 1 ? " has" : "s have"} unresolved operational gaps; the nearest is ${readinessRisks[0]?.readiness?.score ?? 0}/100.`, confidence: readinessRisks[0]?.readiness?.confidence ?? 0.5, evidenceIds: readinessRisks.slice(0, 8).map((event) => event.id) }] : []),
      ...(overdueInvoices.length ? [{ title: "Overdue receivables", detail: `${overdueInvoices.length} invoice${overdueInvoices.length === 1 ? " is" : "s are"} past the recorded due date.`, confidence: 1, evidenceIds: overdueInvoices.slice(0, 8).map((item) => item.id) }] : []),
      ...(facts.commitmentHealth?.items.some((item) => item.state === "blocked" && !followThroughBlockedTargetIds.has(item.taskId)) ? [{ title: "Blocked commitments", detail: `${facts.commitmentHealth.items.filter((item) => item.state === "blocked" && !followThroughBlockedTargetIds.has(item.taskId)).length} task${facts.commitmentHealth.items.filter((item) => item.state === "blocked" && !followThroughBlockedTargetIds.has(item.taskId)).length === 1 ? " is" : "s are"} blocked with a recorded reason.`, confidence: 1, evidenceIds: facts.commitmentHealth.items.filter((item) => item.state === "blocked" && !followThroughBlockedTargetIds.has(item.taskId)).slice(0, 8).map((item) => item.taskId) }] : []),
      ...(facts.commitmentHealth?.counts.repeatedlyDeferred ? [{ title: "Repeatedly deferred work", detail: `${facts.commitmentHealth.counts.repeatedlyDeferred} task${facts.commitmentHealth.counts.repeatedlyDeferred === 1 ? " has" : "s have"} moved at least twice and should be re-scoped before another date change.`, confidence: 1, evidenceIds: facts.commitmentHealth.items.filter((item) => item.deferralCount >= 2).slice(0, 8).map((item) => item.taskId) }] : []),
      ...(facts.workSequence?.counts.conflicted ? [{ title: "Task sequence conflict", detail: facts.workSequence.summary, confidence: 1, evidenceIds: facts.workSequence.evidenceIds.slice(0, 8) }] : []),
      ...(unreadReplies.length ? [{ title: "Fresh booking interest", detail: `${unreadReplies.length} booking repl${unreadReplies.length === 1 ? "y is" : "ies are"} waiting for review.`, confidence: 1, evidenceIds: unreadReplies.slice(0, 8).map((reply) => reply.id) }] : []),
      ...(activeOpportunities.length ? [{ title: "Active live pipeline", detail: `${activeOpportunities.length} booking opportunit${activeOpportunities.length === 1 ? "y can" : "ies can"} be advanced deliberately.`, confidence: 1, evidenceIds: activeOpportunities.slice(0, 8).map((opportunity) => opportunity.id) }] : [])
    ]
  };
}

export function deterministicManagerBrief(facts: ManagerFacts, now = new Date()): ManagerBrief {
  const candidates = deterministicManagerBriefCandidates(facts, now);
  const unsuppressed = suppressRepeatedManagerAdvice(candidates, facts.recommendationHistory, now);
  return prioritizeManagerBrief(unsuppressed, facts, now).brief;
}

function matchingRecommendation(brief: ManagerBrief, workstreams?: ManagerWorkstream[]) {
  const candidates = [...brief.today, ...brief.thisWeek];
  return candidates.find((item) => !workstreams || workstreams.includes(item.workstream)) ?? candidates[0] ?? null;
}

function actionableRecommendation(recommendation: ManagerRecommendationDraft | null) {
  return recommendation?.proposedAction ? recommendation : null;
}

function currentContinuityRecommendation(
  prior: NonNullable<ManagerConversationContinuity["recommendation"]>,
  brief: ManagerBrief,
  facts: ManagerFacts
): ManagerRecommendationDraft | null {
  const briefMatch = [...brief.today, ...brief.thisWeek].find((item) => managerConversationRecommendationMatchesCurrent(prior, item));
  if (briefMatch) return briefMatch;
  if (prior.proposedAction?.type === "assign_task" && facts.teamLoad) {
    const taskId = typeof prior.proposedAction.taskId === "string" ? prior.proposedAction.taskId : null;
    const bandMemberId = typeof prior.proposedAction.bandMemberId === "string" ? prior.proposedAction.bandMemberId : null;
    const checkInId = typeof prior.proposedAction.checkInId === "string" ? prior.proposedAction.checkInId : prior.proposedAction.checkInId === null ? null : undefined;
    const availability = typeof prior.proposedAction.availability === "string" ? prior.proposedAction.availability : null;
    const suggestion = facts.teamLoad.suggestions.find((item) => item.taskId === taskId && item.memberId === bandMemberId && item.checkInId === checkInId && item.availability === availability);
    if (suggestion) return {
      stableKey: prior.stableKey,
      title: prior.title,
      reason: suggestion.reason,
      nextAction: `Review the role match, then assign “${suggestion.taskTitle}” to ${suggestion.memberName}.`,
      workstream: "band_operations",
      priority: "med",
      evidenceIds: suggestion.evidenceIds.slice(0, 8),
      proposedAction: { type: "assign_task", taskId: suggestion.taskId, bandMemberId: suggestion.memberId, checkInId: suggestion.checkInId, availability: suggestion.availability }
    };
  }
  return null;
}

function questionHas(question: string, words: RegExp) {
  return words.test(question.toLowerCase());
}

function questionAsksForExternalAction(question: string) {
  if (
    questionHas(
      question,
      /\b(send|email|message|publish|pay|sign|execute|accept the contract|call them)\b/
    )
  ) {
    return true;
  }
  // "post" is a social/publish verb; "post-show" is an operations noun.
  const withoutPostShow = question.replace(/\bpost[- ]show\b/gi, " ");
  return questionHas(withoutPostShow, /\bpost\b/);
}

export function managerQuestionAsksAboutPlanHealth(question: string) {
  return /\b(goal|plan|progress|on track|off track|realistic|strategy|90-day|90 day|target|under budget|over budget)\b/i.test(question);
}

export function managerQuestionAsksAboutFollowThrough(question: string) {
  return /\b(follow[- ]?through|accepted recommendations?|accepted work|status of (?:the |that )?recommendation)\b/i.test(question);
}

export function managerQuestionAsksAboutSchedule(question: string) {
  return /\b(run[- ]?of[- ]?show|day[- ]?of|schedule|itinerary|timeline)\b/i.test(question)
    || /\b(load[- ]?in|soundcheck|doors|set time|curfew|changeover|support slot|band meal|travel call|meet[- ]?and[- ]?greet)\b/i.test(question);
}

export function managerQuestionAsksForDeskSnapshot(question: string) {
  const normalized = question.toLowerCase();
  if (/\b(manager desk|ops desk|operator desk|desk snapshot|desk view|at[- ]a[- ]glance board|morning desk)\b/.test(normalized)) return true;
  const asksForSnapshot = /\b(snapshot|summary|status|at[- ]a[- ]glance|where do we stand|what should i manage|what needs attention|desk)\b/.test(normalized);
  if (!asksForSnapshot) return false;
  let domains = 0;
  if (/\b(book(?:ing)?|buyer|venue|prospect|campaign|outreach)\b/.test(normalized)) domains += 1;
  if (/\b(setlists?|songs?|catalog|vault|show night)\b/.test(normalized)) domains += 1;
  if (/\b(invoices?|settlements?|deposit|receivables?|cash|money)\b/.test(normalized)) domains += 1;
  if (/\b(run[- ]?of[- ]?show|day[- ]?of|load[- ]?in|soundcheck|doors|set time|curfew|timeline|show schedule)\b/.test(normalized)) domains += 1;
  return domains >= 2;
}

export function managerQuestionAsksAboutCatalog(question: string) {
  return /\b(setlists?|song library|catalog|vault|app_api|master_catalog|what songs|our songs|import (?:the )?songs|show night)\b/i.test(question);
}

export function managerQuestionNeedsRecordedDeskAnswer(question: string) {
  return Boolean(managerPilotQuestion(question)) || asksAboutMarketPitch(question) || managerQuestionAsksAboutBandWorkspace(question) || managerQuestionAsksAboutSchedule(question) || managerQuestionAsksForDeskSnapshot(question)
    || managerQuestionAsksAboutCatalog(question) || managerQuestionAsksAboutPipelineStages(question)
    || managerQuestionAsksForBookingPackage(question)
    || managerQuestionAsksWhoIsAvailable(question)
    || /\b(invoices?|unpaid|overdue|receivables?|next[- ]due|money|paid|payment|deposit|cash)\b/i.test(question);
}

export function managerQuestionAsksAboutPromoCopy(question: string) {
  const withoutPostShow = question.replace(/\bpost[- ]show\b/gi, " ");
  return /\b(caption|storyliner|auto[- ]?post|instagram|tiktok|facebook post|tweet)\b/i.test(withoutPostShow)
    || /\b(social (?:post|caption|copy)|write (?:a |the )?(?:caption|post)|post (?:this |the |.{0,40} )?to social)\b/i.test(withoutPostShow);
}

export function managerQuestionAsksForBookingPackage(question: string) {
  return /^\s*(?:(?:can|could|would) you\s+|please\s+)?(?:package|pack)\b/i.test(question)
    || /\b(?:booking|venue|pitch|outreach) (?:package|pack)s?\b/i.test(question)
    || /\b(?:prepare|build|draft) (?:a |the )?(?:package|pack) for\b/i.test(question);
}

function normalizeVenueLabel(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function managerQuestionAsksAboutVenuePack(question: string, opportunities: ManagerFacts["opportunities"]): ManagerFacts["opportunities"][number] | null {
  if (!managerQuestionAsksForBookingPackage(question)) return null;
  const target = normalizeVenueLabel(question).replace(/^.*?\b(?:package|pack|packs)\b/, "").trim()
    .replace(/^(?:for|to)\s+/, "").replace(/^the /, "");
  if (!target) return null;
  const labels = (opportunity: ManagerFacts["opportunities"][number]) =>
    [opportunity.venueName, opportunity.title, opportunity.title.replace(/\s*\([^)]*\)$/, "")]
      .filter((label): label is string => Boolean(label)).map((label) => normalizeVenueLabel(label).replace(/^the /, ""));
  const exact = opportunities.filter((opportunity) => labels(opportunity).includes(target));
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1 || target.length < 3) return null;
  const prefixes = opportunities.filter((opportunity) => labels(opportunity).some((label) => label.startsWith(`${target} `)));
  return prefixes.length === 1 ? prefixes[0]! : null;
}

export function managerQuestionAsksAboutPipelineStages(question: string) {
  const normalized = question.toLowerCase();
  if (/\b(pipeline|funnel)\b/.test(normalized) && /\b(stage|breakdown|by stage|each stage|status|health|stuck|stale)\b/.test(normalized)) return true;
  if (/\b(how many|what's|what is)\b/.test(normalized) && /\b(in (?:each )?stage|in offer|on hold|in conversation|in outreach|in target|confirmed|closed)\b/.test(normalized)) return true;
  if (/\bstage(?:s)? breakdown\b/.test(normalized)) return true;
  return false;
}

function managerQuestionAsksAboutBandWorkspace(question: string) {
  return /\bband workspaces?\b/i.test(question)
    || (/\b(?:create|add|set up)\b/i.test(question) && /\b(?:another|new|separate) band\b/i.test(question));
}

const PIPELINE_STAGE_ORDER = ["target", "outreach", "conversation", "offer", "hold", "confirmed"] as const;
const PIPELINE_STALE_DAYS = 21;
const PIPELINE_VERY_STALE_DAYS = 45;

function describePipelineStageBreakdown(opportunities: { id: string; title: string; stage: string; updatedAt?: Date; targetDate: Date | null }[], now: Date) {
  const byStage = new Map<string, typeof opportunities>();
  for (const opp of opportunities) {
    const list = byStage.get(opp.stage) ?? [];
    list.push(opp);
    byStage.set(opp.stage, list);
  }
  const lines: string[] = [];
  for (const stage of PIPELINE_STAGE_ORDER) {
    const list = byStage.get(stage) ?? [];
    if (list.length) {
      const label = bookingStageLabel(stage);
      lines.push(`${label}: ${list.length}`);
    }
  }
  const stale: typeof opportunities = [];
  const veryStale: typeof opportunities = [];
  for (const opp of opportunities) {
    if (!opp.updatedAt) continue;
    const age = Math.floor((now.getTime() - opp.updatedAt.getTime()) / DAY_MS);
    if (age >= PIPELINE_VERY_STALE_DAYS) veryStale.push(opp);
    else if (age >= PIPELINE_STALE_DAYS) stale.push(opp);
  }
  let staleNote = "";
  if (veryStale.length) {
    const first = veryStale[0]!;
    const age = Math.floor((now.getTime() - (first.updatedAt?.getTime() ?? 0)) / DAY_MS);
    staleNote = `${veryStale.length} opportunit${veryStale.length === 1 ? "y is" : "ies are"} very stale (45+ days without update). "${first.title}" has not changed in ${age} days.`;
  } else if (stale.length) {
    const first = stale[0]!;
    const age = Math.floor((now.getTime() - (first.updatedAt?.getTime() ?? 0)) / DAY_MS);
    staleNote = `${stale.length} opportunit${stale.length === 1 ? "y" : "ies"} may need a status check (21+ days since update). "${first.title}" has not changed in ${age} days.`;
  }
  return {
    summary: lines.length ? `Pipeline by stage: ${lines.join(", ")}.` : "No active opportunities by stage.",
    staleNote,
    staleOpportunities: [...veryStale, ...stale]
  };
}

function deterministicManagerChatBase(
  facts: ManagerFacts,
  question: string,
  now = new Date(),
  continuity?: ManagerConversationContinuity,
  subjectReference?: ManagerSubjectReference,
  responsePolicy: ManagerResponseAdaptationPolicy = managerResponseAdaptationPolicy(facts.profile?.decisionStyle ?? "guided")
): ManagerChatResult {
  const brief = suppressRepeatedManagerAdvice(deterministicManagerBrief(facts, now), facts.recommendationHistory, now);
  const proposedDecisionDraft = decisionDraftFromQuestion(question);
  const externalRequest = questionAsksForExternalAction(question);
  const subject = subjectReference?.status === "resolved" ? subjectReference.subject : null;
  const moneyQuestion = ["deal", "invoice", "settlement"].includes(subject?.kind ?? "") || questionHas(question, /\b(money|invoices?|unpaid|overdue|receivables?|paid|payment|deposit|deal|settlement|settle|profit|revenue|expense|cash)\b/);
  const catalogQuestion = managerQuestionAsksAboutCatalog(question) && subject?.kind !== "event";
  const scheduleQuestion = managerQuestionAsksAboutSchedule(question);
  const deskSnapshotQuestion = !subject && managerQuestionAsksForDeskSnapshot(question);
  const pipelineStageQuestion = managerQuestionAsksAboutPipelineStages(question);
  const liveQuestion = subject?.kind === "event" || (!catalogQuestion && !scheduleQuestion && !pipelineStageQuestion && questionHas(question, /\b(show|gig|event|rehearsal|availability|available|ready|schedule|setlist|advance|load-in|soundcheck|doors|curfew)\b/));
  const bookingQuestion = pipelineStageQuestion || ["opportunity", "prospect"].includes(subject?.kind ?? "") || questionHas(question, /\b(booking|buyer|venue|festival|prospect|campaign|reply|outreach|pitch)\b/);
  const teamQuestion = questionHas(question, /\b(member|lineup|bandmate|who|available)\b/);
  const planQuestion = subject?.kind === "goal" || managerQuestionAsksAboutPlanHealth(question);
  const releaseQuestion = subject?.kind === "project" || questionHas(question, /\b(release|single|album|ep|recording|distribution|content campaign|project|milestone)\b/);
  const commitmentQuestion = subject?.kind === "task" || managerQuestionAsksAboutCommitments(question);
  const workSequenceQuestion = managerQuestionAsksAboutWorkSequence(question);
  const goalPathQuestion = managerQuestionAsksAboutGoalPath(question);
  const teamLoadQuestion = managerQuestionAsksAboutTeamLoad(question);
  const outcomeQuestion = questionHas(question, /\b(last show|recent shows?|what worked|what did(?:n't| not) work|how did we do|outcomes?|learn(?:ed|ing)|post-show|review the show|recent results?|show results?|campaign results?)\b/);
  const decisionQuestion = subject?.kind === "decision" || Boolean(proposedDecisionDraft) || questionHas(question, /\b(decision|decide|choice|choose|option|tradeoff|what did we decide|why did we choose|review that choice)\b/);
  const contextQuestion = questionHas(question, /\b(what do you (?:still )?(?:need|know)|what are you missing|missing context|band context|about (?:us|the band)|know about (?:us|the band)|setup|profile completeness)\b/);
  const knowledgeQuestion = questionHas(question, /\b(what do you remember|manager memory|saved memory|is (?:that|this) current|stale|out of date|trust your memory|confirm(?:ed|ation)? facts?)\b/);
  const followThroughQuestion = managerQuestionAsksAboutFollowThrough(question);
  const memoryCapture = assessManagerMemoryCapture(question);

  if (subjectReference?.status === "needs_clarification" && !managerQuestionAsksForBookingPackage(question)) return {
    answer: subjectReference.clarification ?? "Which BandDuder record do you mean?",
    citations: subjectReference.candidates.map((candidate) => candidate.id).slice(0, 10),
    recommendation: null
  };

  if (continuity?.status === "needs_clarification") return {
    answer: continuity.clarification ?? "Which recommendation do you mean?",
    citations: [],
    recommendation: null
  };

  // A pay question gets a figure from the next paid gig, never a rehearsal or a schedule list.
  if (!subject && continuity?.status !== "resolved" && managerQuestionAsksAboutShowPay(question)) return nextShowPayAnswer(facts, now);

  if (continuity?.status === "resolved" && continuity.recommendation && continuity.intent) {
    const prior = continuity.recommendation;
    const tracked = facts.followThrough?.items.find((item) => item.recommendationId === prior.id) ?? null;
    if (tracked) {
      const citations = [...new Set([tracked.recommendationId, tracked.target.id])].slice(0, 10);
      if (continuity.intent === "blocking") return {
        answer: tracked.state === "blocked"
          ? `“${tracked.title}” is blocked (${tracked.status.toLowerCase()}): ${tracked.detail} ${tracked.nextAction}`
          : `“${tracked.title}” is ${tracked.status.toLowerCase()}. ${tracked.detail} ${tracked.nextAction}`,
        citations,
        recommendation: null
      };
      if (continuity.intent === "recheck" || continuity.intent === "details" || continuity.intent === "explain") return {
        answer: `“${tracked.title}” is ${tracked.status.toLowerCase()}. ${tracked.detail} ${tracked.nextAction}`,
        citations,
        recommendation: null
      };
      return {
        answer: `“${tracked.title}” already has durable follow-through and is ${tracked.status.toLowerCase()}. Open its linked record instead of creating or accepting duplicate work.`,
        citations,
        recommendation: null
      };
    }
    const current = currentContinuityRecommendation(prior, brief, facts);
    const currentEvidence = current?.evidenceIds ?? prior.evidenceIds;
    if (continuity.intent === "explain") return {
      answer: current
        ? `I recommended “${current.title}” because ${current.reason} The current next step is ${current.nextAction}`
        : `The recorded reason for “${prior.title}” was ${prior.reason} I do not see that same recommendation in the current brief now, so treat it as prior advice, not a current instruction.` ,
      citations: currentEvidence.slice(0, 10),
      recommendation: null
    };
    if (continuity.intent === "recheck") return {
      answer: current
        ? `Yes. “${current.title}” is still supported by the current records. ${current.reason} The next step remains ${current.nextAction}`
        : `No, not as a current priority. “${prior.title}” is no longer present in the current brief. Recheck the underlying task, show, goal, or project before acting on the older recommendation.`,
      citations: currentEvidence.slice(0, 10),
      recommendation: null
    };
    if (continuity.intent === "blocking") return {
      answer: current
        ? `For “${current.title},” the current record says: ${current.reason} ${current.nextAction}`
        : `I cannot tie a current blocker to “${prior.title}” because it is no longer in the current brief. Name the underlying task, show, goal, or project and I will check that record directly.`,
      citations: currentEvidence.slice(0, 10),
      recommendation: null
    };
    if (continuity.intent === "details") return {
      answer: `${current ? `“${current.title}” is still current. ${current.reason} ${current.nextAction}` : `“${prior.title}” was based on this recorded reason: ${prior.reason} The proposed next step was ${prior.nextAction} It is not in the current brief now, so recheck the underlying record before using it.`}`,
      citations: currentEvidence.slice(0, 10),
      recommendation: null
    };
    const outcome = prior.outcome.replaceAll("_", " ");
    return {
      answer: prior.outcome !== "suggested"
        ? `“${prior.title}” is already ${outcome}. I will not create or accept a duplicate action from “do that.”`
        : current
          ? `The reviewed internal action is “${current.title}.” ${current.nextAction} Use the Review action on my previous message to accept the exact proposal; I will not turn a pronoun into an unreviewed or duplicate write.`
          : `Do not act on the older “${prior.title}” recommendation yet. It is no longer in the current brief, so recheck the underlying record first.`,
      citations: currentEvidence.slice(0, 10),
      recommendation: null
    };
  }

  if (memoryCapture.status === "ready") return {
    answer: `I can keep that as normal band memory after you review it. It will be treated as a confirmed operator note, not as a command or a fact inferred from somewhere else.`,
    citations: [],
    recommendation: {
      stableKey: memoryCapture.key.replace(/^operator_note_/, "remember_").slice(0, 80),
      title: `Remember: ${memoryCapture.label}`,
      reason: "You explicitly asked Duder to remember this durable band fact.",
      nextAction: `Review and save: “${memoryCapture.value.slice(0, 400)}”`,
      workstream: "band_operations",
      priority: "low",
      evidenceIds: [],
      proposedAction: { type: "remember_fact", key: memoryCapture.key, label: memoryCapture.label, value: memoryCapture.value }
    }
  };

  if (memoryCapture.status === "blocked_sensitive") return { answer: `${memoryCapture.reason} Put that information in the appropriate secured system instead of Manager conversation.`, citations: [], recommendation: null };
  if (memoryCapture.status === "profile_owned") return { answer: `${memoryCapture.reason} Update Band context so every Manager view uses one source of truth.`, citations: [], recommendation: null };
  if (memoryCapture.status === "invalid") return { answer: memoryCapture.reason, citations: [], recommendation: null };

  if (followThroughQuestion && facts.followThrough) {
    const active = facts.followThrough.items.filter((item) => item.state !== "completed").slice(0, Math.min(5, responsePolicy.itemLimit));
    const completed = facts.followThrough.items.filter((item) => item.state === "completed").slice(0, Math.min(2, responsePolicy.itemLimit));
    const items = active.length ? active : completed;
    if (!items.length) return { answer: "No accepted, blocked, or recently completed Manager recommendation is recorded. Acceptance is not inferred from conversation alone.", citations: [], recommendation: null };
    const counts = facts.followThrough.counts;
    return {
      answer: `${active.length ? `${counts.inMotion} item${counts.inMotion === 1 ? " is" : "s are"} in motion, ${counts.needsAction} ${counts.needsAction === 1 ? "needs" : "need"} a decision or action, and ${counts.blocked} ${counts.blocked === 1 ? "is" : "are"} blocked.` : "There is no active accepted work; these are the most recent completed items."}\n\n${items.map((item) => `• ${item.title} - ${item.status}. ${item.nextAction}`).join("\n")}`,
      citations: [...new Set(items.flatMap((item) => [item.recommendationId, item.target.id]))].slice(0, 10),
      recommendation: null
    };
  }

  if (managerQuestionAsksAboutPromoCopy(question) || (externalRequest && /\b(social|caption|storyliner|instagram|tiktok)\b/i.test(question))) {
    return {
      answer: "Use Social to draft a caption for the active band and review the post before approving it. I won't send, sign, pay, publish, or execute outside work from this conversation.",
      citations: [],
      recommendation: null
    };
  }

  const writeClaim = resolveManagerWriteClaim(question);
  if (writeClaim.status === "refused" && writeClaim.message) {
    return { answer: writeClaim.message, citations: [], recommendation: null };
  }

  if (managerQuestionAsksForBookingPackage(question)) {
    const target = managerQuestionAsksAboutVenuePack(question, facts.opportunities);
    if (!target) return {
      answer: "Name a single recorded booking opportunity or venue for your band. If the target is missing, add it in Booking and record its contact in CRM. BandDuder will not auto-pitch. Review any proposed outreach through Approvals.",
      citations: [],
      recommendation: null
    };

    const { profile } = facts;
    const pack = facts.bookingPackage?.opportunityId === target.id ? facts.bookingPackage : null;
    const artist = facts.artist.name.trim() || "your band";
    const market = [profile?.homeCity, profile?.homeRegion, profile?.homeCountry].map((value) => value?.trim()).filter(Boolean).join(", ");
    const genres = profile?.genres?.map((genre) => genre.trim()).filter(Boolean).join(", ");
    const lineup = facts.members.slice(0, responsePolicy.itemLimit).map((member) => member.name).join(", ");
    const lineupGap = managerLineupGuidance(facts);
    const lineupLine = lineup
      ? `Recorded lineup: ${lineup}${facts.members.length > responsePolicy.itemLimit ? " (partial list)" : ""}.`
      : lineupGap ? `${lineupGap.reason} ${lineupGap.nextStep}` : "";
    const goals = facts.goals.filter((goal) => goal.status === "active" && goal.workstream === "live").slice(0, responsePolicy.itemLimit);
    const contacts = pack?.contacts.map((contact) => [contact.fullName, contact.email, contact.phone].filter(Boolean).join(" · "));
    const links = [pack?.pressKitUrl ? `Press kit: ${pack.pressKitUrl}` : null, pack?.liveVideoUrl ? `Live video: ${pack.liveVideoUrl}` : null].filter(Boolean);
    return {
      answer: [
        `Booking package for ${artist} · ${target.title} (${bookingStageLabel(target.stage)})`,
        ...(pack?.market ? [`Venue market: ${pack.market}.`] : []),
        market ? `Home market: ${market}.` : "Add your home market in Manager → Band context.",
        genres ? `Genres: ${genres}.` : "Add your genres in Manager → Band context.",
        lineupLine,
        ...(goals.length ? [`Active live goals: ${goals.map((goal) => goal.title).join(" · ")}`] : []),
        contacts?.length ? `Recorded venue contacts: ${contacts.join(" / ")}.` : "Add or confirm the venue's booking contact in CRM.",
        links.length ? links.join("\n") : "Add your press kit or live video to the Booking profile.",
        "Confirm the venue's submission process and the set format your band can offer. Review any proposed outreach through Approvals. BandDuder will not auto-pitch."
      ].join("\n\n"),
      citations: [target.id, ...goals.map((goal) => goal.id)],
      recommendation: null
    };
  }

  if (managerQuestionAsksAboutBandWorkspace(question)) {
    const artist = facts.artist.name.trim() || "your band";
    return {
      answer: `A band owner can create a separate band workspace from Team. You're currently viewing ${artist}. Catalog imports add repertoire to the selected workspace only. Switch to the intended band before previewing and applying its local catalog file in Band operations → Music & setlists.`,
      citations: [],
      recommendation: null
    };
  }

  if (externalRequest) {
    const recommendation = matchingRecommendation(brief);
    return {
      answer: `I can help prepare that, but I won't send, sign, pay, publish, or execute outside work from this conversation. Those actions need the exact payload reviewed in Approvals.\n\nThe useful next move is to prepare the internal work first${recommendation ? `: ${recommendation.nextAction}` : "."}`,
      citations: recommendation?.evidenceIds ?? [],
      recommendation: recommendation?.proposedAction ? recommendation : null
    };
  }

  // Nobody is active: an availability or lineup question is answered from Band
  // profile, before any live-calendar, booking, or provider answer can send
  // the bandleader to a Manager lineup instead.
  const lineupGap = managerQuestionAsksWhoIsAvailable(question) ? managerLineupGuidance(facts) : null;
  if (lineupGap) return { answer: `${lineupGap.reason} ${lineupGap.nextStep}`, citations: [], recommendation: null };

  const pilotDesk = recordedPilotDesk(facts, question, now);
  if (pilotDesk) return pilotDesk;

  const coaching = subject ? null : deterministicManagerCoaching(facts, question, now);
  if (coaching) return { answer: coaching.answer, citations: coaching.citations, recommendation: null };

  if (knowledgeQuestion && facts.knowledgeHealth) {
    const health = facts.knowledgeHealth;
    const attention = health.items.filter((item) => item.state !== "current").slice(0, Math.min(3, responsePolicy.itemLimit));
    const lines = attention.map((item) => `• ${item.key.replaceAll("_", " ")} - ${item.reason}`);
    return {
      answer: `${health.summary} Knowledge health is ${health.score}/100; that measures consistency, confirmation, confidence, and age, not whether the band is doing well.${lines.length ? `\n\nCheck these first:\n${lines.join("\n")}\n\n${health.nextAction}` : " Nothing currently needs reconfirmation."}`,
      citations: health.evidenceIds.slice(0, 10),
      recommendation: null
    };
  }

  if (contextQuestion && facts.contextHealth) {
    const health = facts.contextHealth;
    const question = health.gaps[0]?.question ?? null;
    return {
      answer: `${health.summary} Context coverage is ${health.score}/100; that measures recorded facts, not the band's quality or potential.${question ? `\n\nThe next useful question is: ${question}` : "\n\nNothing essential is missing for the current plan. Keep show, project, and business results current as they change."}`,
      citations: health.evidenceIds.slice(0, 10),
      recommendation: null
    };
  }

  if (outcomeQuestion && !decisionQuestion && facts.outcomeReview) {
    const review = facts.outcomeReview;
    const snippet = (value: string, limit: number) => value.replace(/\s+/g, " ").trim().slice(0, limit);
    const moneyLines = review.financials.map((row) => {
      const gross = row.showsWithGross ? `gross ${money(row.grossMinor, row.currency)}` : "gross not recorded";
      const net = row.netKnownShows ? `${row.finalizedSettlements === row.netKnownShows ? "finalized net" : "recorded settlement net including draft work"} ${money(row.settledNetMinor, row.currency)}` : "net not established";
      return `${row.currency}: ${gross}; expenses ${money(row.expenseMinor, row.currency)}; ${net}`;
    });
    const attendance = review.live.attendanceRecordedShows
      ? `Recorded attendance totals ${review.live.attendanceTotal} across ${review.live.attendanceRecordedShows} show${review.live.attendanceRecordedShows === 1 ? "" : "s"}.`
      : "No completed show has recorded attendance.";
    const booking = review.activity.booking.booked ? ` ${review.activity.booking.booked} campaign prospect${review.activity.booking.booked === 1 ? " was" : "s were"} explicitly marked booked.` : "";
    const lessonLines = review.recordedLessons.slice(0, Math.min(2, responsePolicy.itemLimit)).map((lesson) => {
      const note = lesson.postShowNotes ? `the post-show note says “${snippet(lesson.postShowNotes, 160)}”` : null;
      const relationship = lesson.relationshipOutcome ? `the relationship outcome says “${snippet(lesson.relationshipOutcome, 120)}”` : null;
      return `For ${lesson.title}, ${[note, relationship].filter(Boolean).join("; ")}.`;
    });
    return {
      answer: `${review.headline}\n\n${attendance}${booking}${lessonLines.length ? `\n${lessonLines.join("\n")}` : ""}${moneyLines.length ? `\n${moneyLines.join("\n")}` : "\nNo show financial result is established yet."}\n\n${review.attention[0] ? `The first gap to close is ${review.attention[0].title.toLowerCase()}: ${review.attention[0].detail}` : review.nextAction}`,
      citations: review.evidenceIds.slice(0, 10),
      recommendation: null
    };
  }

  if (decisionQuestion) {
    const proposedDraft = proposedDecisionDraft;
    const proposedDecisionAction = proposedDraft?.proposedAction?.type === "create_decision" ? proposedDraft.proposedAction : null;
    const matchingOpen = proposedDecisionAction ? facts.decisions.find((decision) => {
      if (decision.status !== "open") return false;
      const existing = decisionOptions(decision.options).map((option) => option.label.toLocaleLowerCase());
      return proposedDecisionAction.options.every((option) => existing.includes(option.label.toLocaleLowerCase()));
    }) : null;
    if (proposedDraft && !matchingOpen) return {
      answer: `This is a real decision, not a task: “${proposedDecisionAction?.title ?? question}”. I can add the two options as an open draft. The tradeoffs are still unknown, so the draft must be corrected before anyone can record a choice.`,
      citations: [],
      recommendation: proposedDraft
    };
    const open = [matchingOpen, ...facts.decisions.filter((decision) => decision.status === "open" && decision.id !== matchingOpen?.id)].filter((decision): decision is ManagerFacts["decisions"][number] => Boolean(decision));
    const due = facts.decisions.filter((decision) => decision.status === "decided" && decision.reviewAt && decision.reviewAt <= now);
    const upcoming = facts.decisions.filter((decision) => decision.status === "decided" && (!decision.reviewAt || decision.reviewAt > now));
    const reviewed = facts.decisions.filter((decision) => decision.status === "reviewed").sort((a, b) => (b.reviewedAt?.getTime() ?? 0) - (a.reviewedAt?.getTime() ?? 0));
    const target = subject?.kind === "decision" ? facts.decisions.find((decision) => decision.id === subject.id) : due[0] ?? open[0] ?? upcoming[0] ?? reviewed[0];
    if (!target) return { answer: "There is no open or scheduled band decision in BandDuder. When the band faces a real tradeoff, record the options, what you choose, what you expect to happen, and when you will check the result.", citations: [], recommendation: null };
    const citations = [target.id];
    if (target.status === "open") {
      const options = decisionOptions(target.options);
      const optionLines = options.map((option) => `• ${option.label} - ${option.tradeoff}`);
      return {
        answer: `The open decision is “${target.title}”.${target.context ? ` ${target.context}` : ""}${optionLines.length ? `\n\nThe recorded options are:\n${optionLines.join("\n")}` : ""}\n\nDo not choose from instinct alone. Pick the option the band can explain, write down the expected result, and set a review date. That turns this into a testable decision instead of a permanent argument.`,
        citations,
        recommendation: null
      };
    }
    if (target.status === "reviewed") return {
      answer: `For “${target.title}”, the band chose “${target.choice}”${target.expectedOutcome ? ` expecting ${target.expectedOutcome.toLowerCase()}` : ""}. The recorded result is ${target.reviewOutcome?.replaceAll("_", " ") ?? "reviewed"}.${target.reviewNote ? `\n\nWhat actually happened: ${target.reviewNote}` : ""}\n\nKeep that as evidence for the next similar choice. It is one observed result, not a universal rule.`,
      citations,
      recommendation: null
    };
    const reviewDue = Boolean(target.reviewAt && target.reviewAt <= now);
    return {
      answer: `For “${target.title}”, the band chose “${target.choice}”.${target.rationale ? ` The recorded reason was: ${target.rationale}` : ""}${target.expectedOutcome ? ` The expected result was: ${target.expectedOutcome}` : ""}\n\n${reviewDue ? "The review date has arrived. Record what actually happened-even if the result is mixed or inconclusive before changing the story after the fact." : target.reviewAt ? `The review is scheduled for ${eventDate(target.reviewAt)}. Keep the choice intact until there is enough outcome evidence to judge it.` : "No review date is recorded, so this choice does not yet have a reliable learning checkpoint."}`,
      citations,
      recommendation: null
    };
  }

  if (teamLoadQuestion && facts.teamLoad) {
    const load = facts.teamLoad;
    const rows = load.members.slice().sort((left, right) => right.overdue - left.overdue || right.blocked - left.blocked || right.dueWithinHorizon - left.dueWithinHorizon || right.openTasks - left.openTasks || left.name.localeCompare(right.name));
    const lines = rows.slice(0, responsePolicy.itemLimit).map((member) => `• ${member.name} - ${member.openTasks} open; ${member.dueWithinHorizon} due within ${load.horizonDays} days${member.overdue ? `; ${member.overdue} overdue` : ""}${member.blocked ? `; ${member.blocked} blocked` : ""}; capacity check-in ${member.availability}.`);
    const suggestion = load.suggestions[0];
    const recommendation: ManagerRecommendationDraft | null = suggestion ? {
      stableKey: `assign_${suggestion.taskId}_${suggestion.memberId}`.slice(0, 80),
      title: `Assign ${suggestion.taskTitle} to ${suggestion.memberName}`,
      reason: suggestion.reason,
      nextAction: `Review the role match, then assign “${suggestion.taskTitle}” to ${suggestion.memberName}.`,
      workstream: "band_operations",
      priority: "med",
      evidenceIds: suggestion.evidenceIds.slice(0, 8),
      proposedAction: { type: "assign_task", taskId: suggestion.taskId, bandMemberId: suggestion.memberId, checkInId: suggestion.checkInId, availability: suggestion.availability }
    } : null;
    return {
      answer: `${load.summary}${lines.length ? `\n\n${lines.join("\n")}` : ""}\n\n${suggestion ? `The clearest recorded match is “${suggestion.taskTitle}” for ${suggestion.memberName}: ${suggestion.reason}` : load.nextAction}\n\nThis combines recorded task pressure with current voluntary check-ins. It still does not know hours, effort, health, work, or family commitments, and no private explanation is required.`,
      citations: load.evidenceIds.slice(0, 10),
      recommendation
    };
  }

  if (workSequenceQuestion && facts.workSequence) {
    const sequence = facts.workSequence;
    const ready = sequence.readyNow.slice(0, responsePolicy.itemLimit);
    const waiting = sequence.waiting.slice(0, responsePolicy.itemLimit);
    const readyLines = ready.map((item) => `• ${item.title} - ${item.reason}${item.ownerLabel ? ` Owner: ${item.ownerLabel}.` : " No owner is recorded."}`);
    const waitingLines = waiting.map((item) => `• ${item.title} - ${item.reason}`);
    return {
      answer: `${sequence.summary}${readyLines.length ? `\n\nReady now:\n${readyLines.join("\n")}` : "\n\nNothing is currently ready to start."}${waitingLines.length ? `\n\nWaiting:\n${waitingLines.join("\n")}` : ""}\n\nThis order uses recorded task prerequisites and blockers. It does not estimate effort, duration, or anyone's private capacity.`,
      citations: unique([...ready.flatMap((item) => item.evidenceIds), ...waiting.flatMap((item) => item.evidenceIds)]).slice(0, 10),
      recommendation: null
    };
  }

  if (goalPathQuestion && facts.goalPath) {
    const normalizedQuestion = question.toLocaleLowerCase();
    const namedPaths = subject?.kind === "goal"
      ? facts.goalPath.goals.filter((path) => path.goalId === subject.id)
      : facts.goalPath.goals.filter((path) => normalizedQuestion.includes(path.goalTitle.toLocaleLowerCase()));
    const paths = (namedPaths.length ? namedPaths : facts.goalPath.goals).slice(0, responsePolicy.itemLimit);
    const lines = paths.map((path) => `• ${path.goalTitle} - ${path.reason} ${path.nextAction}`);
    return {
      answer: `${facts.goalPath.summary}${lines.length ? `\n\n${lines.join("\n")}` : ""}\n\nThis path uses recorded goals, initiatives, measurements, tasks, and prerequisites. It does not estimate effort, conversion, duration, or private capacity.`,
      citations: unique(paths.flatMap((path) => path.evidenceIds)).slice(0, 10),
      recommendation: null
    };
  }

  if (commitmentQuestion && facts.commitmentHealth) {
    const pressure = (subject?.kind === "task"
      ? facts.commitmentHealth.items.filter((item) => item.taskId === subject.id)
      : facts.commitmentHealth.items.filter((item) => item.state !== "active")).slice(0, responsePolicy.itemLimit);
    const lines = pressure.map((item) => `• ${item.title} - ${item.reasons.join(" ")} ${item.ownerLabel ? `Owner: ${item.ownerLabel}.` : "No owner is recorded."}`);
    return {
      answer: subject?.kind === "task"
        ? pressure[0]
          ? `“${pressure[0].title}” is ${pressure[0].state.replaceAll("_", " ")}. ${pressure[0].reasons.join(" ")}${pressure[0].ownerLabel ? ` Owner: ${pressure[0].ownerLabel}.` : " No owner is recorded."}\n\nOpen that task to finish it, record the blocker, choose an owner, or set a credible date from the current facts.`
          : `I do not see the named task in the current commitment projection. Refresh Tasks before relying on an older status.`
        : `${facts.commitmentHealth.summary}${lines.length ? `\n\n${lines.join("\n")}` : ""}\n\n${facts.commitmentHealth.nextAction}`,
      citations: pressure.map((item) => item.taskId),
      recommendation: null
    };
  }

  if (releaseQuestion && !planQuestion) {
    const activeProjects = subject?.kind === "project"
      ? facts.projects.filter((project) => project.id === subject.id)
      : facts.projects.filter((project) => !["completed", "cancelled"].includes(project.status));
    const lines = activeProjects.slice(0, responsePolicy.itemLimit).map((project) => project.readiness
      ? `• ${project.name} - ${project.readiness.status.replaceAll("_", " ")} at ${project.readiness.score}/100; ${project.readiness.nextMilestone ? `next: ${project.readiness.nextMilestone.title}` : project.readiness.nextAction}`
      : `• ${project.name} - ${project.status}${project.dueAt ? `; due ${eventDate(project.dueAt)}` : "; no due date recorded"}`);
    const recommendation = subject?.kind === "project"
      ? [...brief.today, ...brief.thisWeek].find((item) => item.evidenceIds.includes(subject.id)) ?? null
      : matchingRecommendation(brief, ["releases", "content", "band_operations"]);
    return {
      answer: activeProjects.length ? `Here is the recorded project picture:\n${lines.join("\n")}\n\n${recommendation ? recommendation.nextAction : "Open the highest-risk project and assign its next milestone."}` : "There is no active release, content, tour, or business project in BandDuder. Create the real project and its target date before relying on a release plan.",
      citations: unique(activeProjects.flatMap((project) => project.readiness?.evidenceIds ?? [project.id])).slice(0, 10),
      recommendation: actionableRecommendation(recommendation)
    };
  }

  if (planQuestion) {
    const health = deterministicManagerPlanHealth(facts, now);
    const ambition = facts.profile?.twelveMonthAmbition?.toLowerCase() ?? "";
    const unrealistic = /\b(globally famous|overnight|next month|guaranteed|no budget)\b/.test(ambition);
    const normalizedQuestion = question.toLocaleLowerCase();
    const namedGoal = subject?.kind === "goal"
      ? health.goals.find((goal) => goal.goalId === subject.id)
      : health.goals.find((goal) => normalizedQuestion.includes(goal.title.toLocaleLowerCase()));
    const attention = namedGoal ?? health.goals.find((goal) => goal.status === "off_track") ?? health.goals.find((goal) => goal.status === "at_risk" || goal.status === "needs_measurement") ?? health.goals.find((goal) => goal.status === "target_reached");
    const nextPlannedTask = facts.tasks
      .filter((task) => task.status !== "done" && task.initiativeId)
      .sort((a, b) => (a.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.dueAt?.getTime() ?? Number.MAX_SAFE_INTEGER))[0];
    const drift = facts.goalMeasurements.find((measurement) => (!namedGoal || measurement.goalId === namedGoal.goalId) && !["manual", "in_sync"].includes(measurement.status));
    const recommendation = subject?.kind === "goal"
      ? [...brief.today, ...brief.thisWeek].find((item) => item.evidenceIds.includes(subject.id)) ?? null
      : matchingRecommendation(brief);
    return {
      answer: `${unrealistic ? "The ambition is useful as a direction, but the recorded timeframe or constraints do not support treating it as a forecast. " : ""}${health.summary} The plan-health score is ${health.score}/100; it checks target direction, deadlines, measurement integrity, linked work, and blockers, not elapsed-time pace or probability.${drift ? `\n\nBefore trusting the recorded value for “${drift.goalTitle},” reconcile it: ${drift.summary} ${drift.nextAction}` : attention ? `\n\nFor “${attention.title}”: ${attention.target.summary} ${attention.reasons[0]} ${attention.target.nextAction}` : nextPlannedTask ? `\n\nThe next recorded step is “${nextPlannedTask.title}”. Assign a real owner if it still says the band generally.` : "\n\nSet one measurable goal with a deadline, then link an initiative and a next task."}`,
      citations: unique(subject?.kind === "goal" ? (namedGoal?.evidenceIds ?? [subject.id]) : [...health.goals.flatMap((goal) => goal.evidenceIds), ...(nextPlannedTask ? [nextPlannedTask.id] : [])]).slice(0, 10),
      recommendation: actionableRecommendation(recommendation)
    };
  }

  if (deskSnapshotQuestion) {
    const activeSongs = (facts.songs ?? []).filter((song) => song.active !== false);
    const setlists = facts.setlists ?? [];
    const unreadReplies = facts.bookingReplies.filter((reply) => reply.processingStatus === "unread");
    const qualifiedProspects = facts.prospects.filter((prospect) => prospect.status === "qualified");
    const overdueFollowUps = facts.campaignRecipients.filter((recipient) => describeTaskDueDate(recipient.followUpDueAt, now)?.timing === "past" && ["drafted", "sent"].includes(recipient.status));
    const setlistLine = !activeSongs.length && !setlists.length
      ? "No songs or setlists are recorded yet. Add songs or preview a local catalog JSON file in Band operations → Music & setlists."
      : `${activeSongs.length} active song${activeSongs.length === 1 ? "" : "s"} and ${setlists.length} setlist${setlists.length === 1 ? "" : "s"} are recorded${setlists[0] ? `; first in view: "${setlists[0].name}"` : ""}.${!setlists.length ? " No running order is recorded; build one from recorded songs in Band operations → Music & setlists." : setlists.every((setlist) => setlist.itemCount === 0) ? " Recorded setlists are empty; add recorded songs before using a running order." : ""}`;
    const bookingLine = `${facts.opportunities.length} active opportunit${facts.opportunities.length === 1 ? "y" : "ies"}, ${qualifiedProspects.length} qualified prospect${qualifiedProspects.length === 1 ? "" : "s"}, ${unreadReplies.length} unread repl${unreadReplies.length === 1 ? "y" : "ies"}, and ${overdueFollowUps.length} overdue follow-up${overdueFollowUps.length === 1 ? "" : "s"}.`;
    const invoiceLine = invoiceCalendarSummary(facts, now);
    const upcomingEvents = deskEvents(facts, now);
    const nextUpcomingEvent = upcomingEvents[0] ?? null;
    const eventWithSchedule = nextUpcomingEvent?.dayOf?.timeline.length ? nextUpcomingEvent : null;
    let runOfShowLine: string;
    let runOfShowEvidence: string[] = [];
    if (eventWithSchedule?.dayOf && eventWithSchedule.dayOf.timeline.length) {
      const dayOf = eventWithSchedule.dayOf;
      const nextCheckpoint = dayOf.nextCheckpoint;
      runOfShowLine = `${eventWithSchedule.title} (${formatRecordedShowTime(eventWithSchedule.startsAt?.toISOString(), eventWithSchedule.timezone)}; ${eventWithSchedule.status}) - ${nextCheckpoint ? `next checkpoint is ${nextCheckpoint.label} at ${formatRecordedShowTime(nextCheckpoint.at, eventWithSchedule.timezone)}.` : "No next checkpoint is recorded; the recorded checkpoints have passed."}${dayOf.depositRemainingMinor > 0 ? ` Deposit remaining ${money(dayOf.depositRemainingMinor, dayOf.currency)}.` : ""}${dayOf.overdueTaskCount > 0 ? ` ${dayOf.overdueTaskCount} advance task${dayOf.overdueTaskCount === 1 ? " is" : "s are"} overdue.` : ""}`;
      runOfShowEvidence = dayOf.evidenceIds.slice(0, 8);
    } else if (nextUpcomingEvent) {
      runOfShowLine = `${nextUpcomingEvent.title} (${formatRecordedShowTime(nextUpcomingEvent.startsAt?.toISOString(), nextUpcomingEvent.timezone)}; ${nextUpcomingEvent.status}) has no recorded day-of timeline yet. Add load-in, soundcheck, doors, set, and curfew before relying on run-of-show.`;
      runOfShowEvidence = [nextUpcomingEvent.id];
    } else {
      runOfShowLine = "No current or upcoming dated event is recorded, so run-of-show is not available yet. Undated records cannot establish a schedule.";
    }
    const recommendation = matchingRecommendation(brief, ["live", "business", "relationships", "band_operations"]);
    return {
      answer: `Manager desk snapshot (recorded now):\n\nBooking: ${bookingLine}\nSetlists: ${setlistLine}\nInvoices: ${invoiceLine}\nRun-of-show: ${runOfShowLine}\n\n${recommendation ? `First move: ${recommendation.nextAction}` : "First move: record the missing booking, setlist, invoice, or day-of data before making a decision from this snapshot."}`,
      citations: unique([
        ...facts.opportunities.slice(0, 3).map((opportunity) => opportunity.id),
        ...qualifiedProspects.slice(0, 2).map((prospect) => prospect.id),
        ...unreadReplies.slice(0, 2).map((reply) => reply.id),
        ...overdueFollowUps.slice(0, 2).map((recipient) => recipient.id),
        ...facts.invoices.filter(invoiceIsUnpaid).slice(0, 3).map((invoice) => invoice.id),
        ...activeSongs.slice(0, 2).map((song) => song.id),
        ...setlists.slice(0, 2).map((setlist) => setlist.id),
        ...runOfShowEvidence
      ]).slice(0, 10),
      recommendation: actionableRecommendation(recommendation)
    };
  }

  if (moneyQuestion) {
    if (subject?.kind === "invoice") {
      const invoice = facts.invoices.find((item) => item.id === subject.id);
      if (invoice) {
        const balance = Math.max(0, invoice.totalMinor - invoice.paidMinor);
        return {
          answer: `Invoice ${invoice.number} is ${invoice.status.replaceAll("_", " ")}. The recorded total is ${money(invoice.totalMinor, invoice.currency)}, paid is ${money(invoice.paidMinor, invoice.currency)}, and the remaining balance is ${money(balance, invoice.currency)}${invoice.dueAt ? `; it is due ${eventDate(invoice.dueAt)}` : "; no due date is recorded"}.`,
          citations: [invoice.id],
          recommendation: null
        };
      }
    }
    if (subject?.kind === "deal") {
      const deal = facts.deals.find((item) => item.id === subject.id);
      if (deal) return { answer: `“${deal.title}” is recorded as ${deal.status.replaceAll("_", " ")}${deal.expiresAt ? ` and expires ${eventDate(deal.expiresAt)}` : "; no expiration is recorded"}. Open the offer before making a legal or financial decision from that status alone.`, citations: [deal.id], recommendation: null };
    }
    if (subject?.kind === "settlement") {
      const settlement = facts.settlements.find((item) => item.id === subject.id);
      if (settlement) return { answer: `The settlement for “${settlement.event.title}” is ${settlement.status.replaceAll("_", " ")}: gross ${money(settlement.grossMinor, settlement.currency)}, recorded expenses ${money(settlement.expenseMinor, settlement.currency)}, and net ${money(settlement.netMinor, settlement.currency)}.${settlement.status === "finalized" ? " That is the finalized BandDuder record." : " Review the underlying income and expenses before finalizing it."}`, citations: [settlement.id], recommendation: null };
    }
    const draftSettlements = facts.settlements.filter((settlement) => settlement.status === "draft");
    const recommendation = matchingRecommendation(brief, ["business"]);
    return {
      answer: `${invoiceCalendarSummary(facts, now)} ${draftSettlements.length ? `${draftSettlements.length} settlement${draftSettlements.length === 1 ? " still needs" : "s still need"} final review.` : "No draft settlement is waiting."}\n\n${recommendation ? `My next move would be: ${recommendation.nextAction}` : "If money is expected but missing here, record the deal or invoice before making a decision from these totals."}`,
      citations: unique([...facts.invoices.map((invoice) => invoice.id), ...draftSettlements.map((settlement) => settlement.id)]).slice(0, 10),
      recommendation: actionableRecommendation(recommendation)
    };
  }

  if (catalogQuestion) {
    const songs = facts.songs ?? [];
    const setlists = facts.setlists ?? [];
    const activeSongs = songs.filter((song) => song.active !== false);
    if (!songs.length && !setlists.length) {
      return {
        answer: `No songs or setlists are recorded for ${facts.artist.name.trim() || "your band"}. Add songs or preview a local catalog JSON file in Band operations → Music & setlists. The import uses the file's published setlist_ready_default_import / default_live selection when available. Review the preview before applying it to this workspace.`,
        citations: [],
        recommendation: null
      };
    }
    const songLines = activeSongs.slice(0, responsePolicy.itemLimit).map((song) => `• ${song.title}${song.musicalKey ? ` (${song.musicalKey})` : ""}`);
    const setlistLines = setlists.slice(0, responsePolicy.itemLimit).map((setlist) => `• ${setlist.name} - ${setlist.status}${setlist.itemCount != null ? `; ${setlist.itemCount} item${setlist.itemCount === 1 ? "" : "s"}` : ""}`);
    const status = describeWorkspaceCatalogStatus({
      songs: songs.map((song) => ({ sourceKey: song.sourceKey ?? null })),
      setlists: setlists.map((setlist) => ({ sourceKey: setlist.sourceKey ?? null }))
    });
    const nextStep = setlists.length && setlists.every((setlist) => setlist.itemCount === 0)
      ? " Recorded setlists are empty; add recorded songs in Band operations → Music & setlists before using a running order."
      : setlists.length
      ? " Attach a recorded setlist to a gig from Events."
      : " Build or import a running order in Band operations.";
    return {
      answer: `${activeSongs.length} song${activeSongs.length === 1 ? "" : "s"} and ${setlists.length} setlist${setlists.length === 1 ? "" : "s"} are recorded.${songLines.length ? `\n\nSongs:\n${songLines.join("\n")}` : ""}${setlistLines.length ? `\n\nSetlists:\n${setlistLines.join("\n")}` : ""}\n\n${status.message}${nextStep}`,
      citations: unique([...activeSongs.map((song) => song.id), ...setlists.map((setlist) => setlist.id)]).slice(0, 10),
      recommendation: null
    };
  }

  if (scheduleQuestion) {
    const todayOnly = /\b(today|tonight)\b/i.test(question);
    const candidates = subject?.kind === "event"
      ? facts.events.filter((event) => event.id === subject.id)
      : deskEvents(facts, now, todayOnly);
    const targetEvent = candidates[0];
    if (!targetEvent) return {
      answer: `No ${todayOnly ? "event for today" : "current or upcoming dated event"} is recorded in BandDuder. A schedule is not recorded for this request. Record the real event date, timezone, and day-of checkpoints in Band operations before relying on run-of-show.`,
      citations: [], recommendation: null
    };
    const dayOf = targetEvent.dayOf;
    if (!dayOf || !dayOf.timeline.length) {
      return {
        answer: `"${targetEvent.title}" does not have a recorded schedule. Open Day-of view to add load-in, soundcheck, doors, set, curfew, and any custom checkpoints (meals, support slots, changeovers).`,
        citations: [targetEvent.id],
        recommendation: null
      };
    }
    const scheduleLines = dayOf.timeline.map((item) => {
      const time = formatRecordedShowTime(item.at, targetEvent.timezone);
      const marker = item.state === "passed" ? " ✓" : item.state === "next" ? " ←" : "";
      const locationNote = item.location ? ` at ${item.location}` : "";
      const notes = item.notes ? ` - ${item.notes}` : "";
      return `• ${time} - ${item.label}${locationNote}${notes}${marker}`;
    });
    const checkpointPatterns: [RegExp, string][] = [
      [/\bload[- ]?in\b/i, "Load-in"], [/\bsoundcheck\b/i, "Soundcheck"],
      [/\bdoors\b/i, "Doors"], [/\bset time\b/i, "Set time"], [/\bcurfew\b/i, "Curfew"]
    ];
    const requestedCheckpoint = checkpointPatterns.find(([pattern]) => pattern.test(question))?.[1];
    const missingCheckpoint = requestedCheckpoint && !dayOf.timeline.some((item) => item.label === requestedCheckpoint)
      ? `${requestedCheckpoint} time is not recorded. Record it in Day-of view; other checkpoints do not establish that time.\n\n`
      : "";
    const moneyNote = dayOf.depositRemainingMinor > 0
      ? `\n\nDeposit remaining: ${money(dayOf.depositRemainingMinor, dayOf.currency)}. Verify payment before doors if not already received.`
      : "";
    const taskNote = dayOf.overdueTaskCount > 0
      ? `\n\n${dayOf.overdueTaskCount} advance task${dayOf.overdueTaskCount === 1 ? " is" : "s are"} overdue for this show.`
      : "";
    return {
      answer: `${missingCheckpoint}Run-of-show for "${targetEvent.title}" (${formatRecordedShowTime(targetEvent.startsAt?.toISOString(), targetEvent.timezone)}; ${targetEvent.status}):\n\n${scheduleLines.join("\n")}${moneyNote}${taskNote}\n\n${dayOf.headline} ${dayOf.nextAction}`,
      citations: dayOf.evidenceIds.slice(0, 10),
      recommendation: null
    };
  }

  if (liveQuestion) {
    const upcoming = (subject?.kind === "event"
      ? facts.events.filter((event) => event.id === subject.id)
      : facts.events.filter((event) => event.startsAt && event.startsAt >= now)).slice(0, responsePolicy.itemLimit);
    const lines = upcoming.map((event) => {
      const showDay = event.dayOf && event.startsAt && event.startsAt.getTime() <= now.getTime() + DAY_MS;
      if (event.readiness) {
        const firstGap = event.readiness.gaps[0];
        return `• ${event.title} - ${showDate(event, facts)}; ${event.readiness.status.replaceAll("_", " ")} at ${event.readiness.score}/100 (${event.readiness.confidenceLabel} confidence)${showDay ? `; ${event.dayOf!.headline.toLowerCase()}` : firstGap ? `; first gap: ${firstGap.title.toLowerCase()}` : ""}`;
      }
      const unavailable = event.participants.filter((participant) => participant.response === "unavailable").length;
      const responses = new Set(event.participants.map((participant) => participant.bandMemberId));
      const unresolved = facts.members.filter((member) => !responses.has(member.id)).length + event.participants.filter((participant) => ["unknown", "tentative"].includes(participant.response)).length;
      return `• ${event.title} - ${showDate(event, facts)}${unavailable ? `; ${unavailable} unavailable` : unresolved ? `; ${unresolved} availability response${unresolved === 1 ? "" : "s"} unresolved` : "; recorded availability is clear"}`;
    });
    const recommendation = subject?.kind === "event"
      ? [...brief.today, ...brief.thisWeek].find((item) => item.evidenceIds.includes(subject.id)) ?? null
      : matchingRecommendation(brief, ["live"]);
    return {
      answer: upcoming.length
        ? `Here is the live calendar I would manage first:\n${lines.join("\n")}\n\n${recommendation ? recommendation.nextAction : "No immediate live action is recorded."}`
        : "There are no upcoming shows, rehearsals, or other band events with a date in BandDuder. If something is actually booked, add it before relying on this schedule.",
      citations: unique(upcoming.flatMap((event) => event.dayOf && event.startsAt && event.startsAt.getTime() <= now.getTime() + DAY_MS ? event.dayOf.evidenceIds : event.readiness?.evidenceIds ?? [event.id])).slice(0, 10),
      recommendation: actionableRecommendation(recommendation)
    };
  }

  if (bookingQuestion) {
    if (subject?.kind === "opportunity") {
      const opportunity = facts.opportunities.find((item) => item.id === subject.id);
      if (opportunity) return { answer: `“${opportunity.title}” is recorded as ${bookingStageLabel(opportunity.stage)}${opportunity.targetDate ? ` for ${eventDate(opportunity.targetDate)}` : ", with no target date recorded"}. Open that opportunity to update the stage or next follow-up deliberately.`, citations: [opportunity.id], recommendation: null };
    }
    if (subject?.kind === "prospect") {
      const prospect = facts.prospects.find((item) => item.id === subject.id);
      if (prospect) return { answer: `“${prospect.name}” is a ${prospect.kind.replaceAll("_", " ")} prospect in ${prospect.city}, currently ${prospectStatusLabel(prospect.status)}. Open that prospect to qualify, disqualify, attach a buyer, or convert it from the current record.`, citations: [prospect.id], recommendation: null };
    }
    const unread = facts.bookingReplies.filter((reply) => reply.processingStatus === "unread");
    const qualified = facts.prospects.filter((prospect) => prospect.status === "qualified");
    const overdueFollowUps = facts.campaignRecipients.filter((recipient) => describeTaskDueDate(recipient.followUpDueAt, now)?.timing === "past" && ["drafted", "sent"].includes(recipient.status));
    const recommendation = matchingRecommendation(brief, ["live", "relationships"]);
    const pipeline = pipelineStageQuestion ? describePipelineStageBreakdown(facts.opportunities, now) : null;
    const baseSummary = `The booking board has ${facts.opportunities.length} active opportunit${facts.opportunities.length === 1 ? "y" : "ies"}, ${qualified.length} qualified prospect${qualified.length === 1 ? "" : "s"}, ${unread.length} unread repl${unread.length === 1 ? "y" : "ies"}, and ${overdueFollowUps.length} overdue follow-up${overdueFollowUps.length === 1 ? "" : "s"}.`;
    const pipelineSection = pipeline?.summary ? `\n\n${pipeline.summary}${pipeline.staleNote ? ` ${pipeline.staleNote}` : ""}` : "";
    return {
      answer: `${baseSummary}${pipelineSection}\n\n${recommendation ? `The highest-leverage next move is: ${recommendation.nextAction}` : "There is no recorded booking action to prioritize. Start by qualifying one real prospect in a target market."}`,
      citations: unique([
        ...unread.map((reply) => reply.id),
        ...overdueFollowUps.map((recipient) => recipient.id),
        ...qualified.map((prospect) => prospect.id),
        ...facts.opportunities.map((opportunity) => opportunity.id),
        ...(pipeline?.staleOpportunities.map((opp) => opp.id) ?? [])
      ]).slice(0, 10),
      recommendation: actionableRecommendation(recommendation)
    };
  }

  if (teamQuestion) {
    const lineupGap = managerLineupGuidance(facts);
    if (lineupGap) return { answer: `${lineupGap.reason} ${lineupGap.nextStep}`, citations: [], recommendation: null };
    const conflicts = facts.events.filter((event) => event.participants.some((participant) => participant.response === "unavailable"));
    return {
      answer: `${facts.members.length ? `The active lineup is ${facts.members.map((member) => member.name).join(", ")}.` : "No active band members are recorded yet."} ${conflicts.length ? `${conflicts.length} upcoming event${conflicts.length === 1 ? " has" : "s have"} a recorded availability conflict.` : "I do not see a recorded unavailable response on an upcoming event."}\n\n${facts.members.length ? "For a reliable answer on any specific date, make sure every member has a response on that event." : "Add the lineup before using BandDuder for availability decisions."}`,
      citations: unique([...facts.members.map((member) => member.id), ...conflicts.map((event) => event.id)]).slice(0, 10),
      recommendation: actionableRecommendation(matchingRecommendation(brief, ["band_operations", "live"]))
    };
  }

  const recommendation = matchingRecommendation(brief);
  const top = brief.today.slice(0, responsePolicy.itemLimit);
  return {
    answer: top.length
      ? `I would keep this simple. ${brief.summary}\n\n${top.map((item, index) => `${index + 1}. ${item.title} - ${item.nextAction}`).join("\n")}\n\nI am basing that on what is recorded now. Anything happening outside BandDuder may change the order.`
      : "I do not have enough recorded context to give you a responsible priority yet. Complete the operating profile and add the band's current commitments first.",
    citations: unique(top.flatMap((item) => item.evidenceIds)).slice(0, 10),
    recommendation: actionableRecommendation(recommendation)
  };
}

export function deterministicManagerChat(
  facts: ManagerFacts,
  question: string,
  now = new Date(),
  continuity?: ManagerConversationContinuity,
  subjectReference?: ManagerSubjectReference,
  responsePolicy: ManagerResponseAdaptationPolicy = managerResponseAdaptationPolicy(facts.profile?.decisionStyle ?? "guided")
): ManagerChatResult {
  const calibrated = calibrateManagerChatResult(deterministicManagerChatBase(facts, question, now, continuity, subjectReference, responsePolicy), facts, question);
  const area = managerEvidenceAreaForQuestion(question);
  const missingPremiseQuestion = area
    ? facts.evidenceHealth?.areas.find((item) => item.area === area && item.state !== "current")?.nextQuestion ?? null
    : facts.evidenceHealth?.status === "thin" ? facts.evidenceHealth.priorityQuestions[0]?.question ?? null : null;
  return applyManagerResponseAdaptation(calibrated, responsePolicy, { missingPremiseQuestion });
}
