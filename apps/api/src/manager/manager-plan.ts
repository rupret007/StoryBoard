import type { BandMode, ManagerGoalMeasurementKind, ManagerGoalTargetDirection, ManagerWorkstream } from "../generated/prisma/enums";

export const MANAGER_PLAN_TEMPLATE_VERSION = "manager_plan_v1";

export type ManagerPlanTaskTemplate = {
  sourceKey: string;
  title: string;
  dueAt: Date;
  ownerLabel: string | null;
};

export type ManagerPlanInitiativeTemplate = {
  sourceKey: string;
  title: string;
  description: string;
  successMetric: string;
  dueAt: Date;
  tasks: ManagerPlanTaskTemplate[];
};

export type ManagerPlanGoalTemplate = {
  sourceKey: string;
  workstream: ManagerWorkstream;
  title: string;
  description: string;
  targetValue: number;
  targetUnit: string;
  currentValue: number;
  targetDirection: ManagerGoalTargetDirection;
  measurementKind: ManagerGoalMeasurementKind;
  deadline: Date;
  initiative: ManagerPlanInitiativeTemplate;
};

function afterDays(now: Date, days: number) {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

function goal(
  key: string,
  workstream: ManagerWorkstream,
  title: string,
  targetValue: number,
  targetUnit: string,
  measurementKind: ManagerGoalMeasurementKind,
  initiativeTitle: string,
  successMetric: string,
  tasks: string[],
  now: Date
): ManagerPlanGoalTemplate {
  return {
    sourceKey: `${MANAGER_PLAN_TEMPLATE_VERSION}:goal:${key}`,
    workstream,
    title,
    description: "Editable 90-day starter target. Change the number or wording when the band has better evidence.",
    targetValue,
    targetUnit,
    currentValue: 0,
    targetDirection: "at_least",
    measurementKind,
    deadline: afterDays(now, 90),
    initiative: {
      sourceKey: `${MANAGER_PLAN_TEMPLATE_VERSION}:initiative:${key}`,
      title: initiativeTitle,
      description: "A starter sequence that turns the goal into visible work; keep, edit, or pause it deliberately.",
      successMetric,
      dueAt: afterDays(now, 90),
      tasks: tasks.map((title, index) => ({
        sourceKey: `${MANAGER_PLAN_TEMPLATE_VERSION}:task:${key}:${index + 1}`,
        title,
        dueAt: afterDays(now, 7 + index * 7),
        ownerLabel: null
      }))
    }
  };
}

export function managerPlanTemplate(bandMode: BandMode, now = new Date()) {
  const release = () => goal(
    "release_cycle", "releases", bandMode === "original" ? "Ship the next release deliberately" : "Complete the next release cycle", 1, "release cycle", "completed_projects",
    "Turn the next release into a dated, owned project",
    "A release date, asset checklist, milestones, and success measure are recorded.",
    ["Choose the release outcome and a realistic target date", "Audit recordings, artwork, distribution, and press assets", "Build the release milestones and first content calendar"], now
  );
  const live = (hybrid: boolean) => goal(
    "live_pipeline", "live", hybrid ? "Grow dependable show revenue" : "Build a dependable paid-show pipeline", hybrid ? 3 : 10, hybrid ? "qualified opportunities" : "qualified buyers", "qualified_prospects",
    "Run one focused booking-market sprint",
    "One market has a ready booking profile, qualified prospects, buyer contacts, and reviewed outreach.",
    ["Finish the booking profile and define what a good-fit show means", "Choose one target market and qualify real prospects", "Attach buyer contacts and prepare a reviewed pitch campaign"], now
  );
  const audience = () => goal(
    "audience_loop", "audience", "Grow a measurable core audience", 3, "measured experiments", "manual",
    "Build an audience loop around shows and releases",
    "Three small audience experiments have an owner, date, measure, and recorded result.",
    ["Choose one audience signal the band can measure consistently", "Design the first show or release audience-capture experiment", "Assign the next three audience experiments and review dates"], now
  );
  const showBusiness = () => goal(
    "show_business", "business", "Make every show financially visible", 1, "documented show process", "manual",
    "Create the band's repeatable show-business checklist",
    "The quote-to-settlement path names required terms, documents, payment checkpoints, expenses, and member payout review.",
    ["Write the minimum deal terms required before accepting a show", "Review the agreement, invoice, deposit, and cancellation workflow", "Define the post-show settlement and member payout checklist"], now
  );

  const goals = bandMode === "original"
    ? [release(), audience()]
    : bandMode === "cover_event"
      ? [live(false), showBusiness()]
      : [live(true), release()];
  return { version: MANAGER_PLAN_TEMPLATE_VERSION, bandMode, startsAt: now, endsAt: afterDays(now, 90), goals };
}

export function isManagerStarterPlanSourceKey(value: string | null | undefined) {
  return Boolean(value?.startsWith(`${MANAGER_PLAN_TEMPLATE_VERSION}:`));
}

export const MANAGER_WEEKLY_PLAN_VERSION = "manager_weekly_plan_v1" as const;
/** "Pitch these 5, follow up these 3, post these 2." */
export const MANAGER_WEEKLY_PLAN_LIMITS = { pitch: 5, follow_up: 3, post: 2 } as const;

export type ManagerWeeklyPlanKind = keyof typeof MANAGER_WEEKLY_PLAN_LIMITS;

export type ManagerWeeklyPlanCandidate = {
  approvalId: string;
  revision: number;
  contentHash: string;
  title: string;
  actionType: string;
  payload: unknown;
  createdAt: Date;
};

export type ManagerWeeklyPlanItem = {
  approvalId: string;
  revision: number;
  contentHash: string;
  kind: ManagerWeeklyPlanKind;
  title: string;
  /** Social posts need an owner to approve. */
  ownerOnly: boolean;
};

export type ManagerWeeklyPlanSection = {
  kind: ManagerWeeklyPlanKind;
  label: string;
  limit: number;
  items: ManagerWeeklyPlanItem[];
  /** Waiting drafts that did not fit this week's limit. */
  later: number;
};

const OUTBOUND_EMAIL_ACTIONS = new Set(["outbound_email_batch", "outbound_email_send_batch"]);
const SECTION_LABELS: Record<ManagerWeeklyPlanKind, { verb: string; heading: string }> = {
  pitch: { verb: "Pitch", heading: "Pitches" },
  follow_up: { verb: "Follow up", heading: "Follow-ups" },
  post: { verb: "Post", heading: "Posts" }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Which weekly bucket a waiting draft belongs to. Replies and other approvals stay out of the plan. */
export function classifyWeeklyPlanApproval(candidate: Pick<ManagerWeeklyPlanCandidate, "actionType" | "payload">): ManagerWeeklyPlanKind | null {
  if (candidate.actionType === "social_post_batch") return "post";
  if (!OUTBOUND_EMAIL_ACTIONS.has(candidate.actionType) || !isRecord(candidate.payload)) return null;
  if (candidate.payload.bookingReplyId) return null;
  if (candidate.payload.followUp) return "follow_up";
  return candidate.payload.campaign || candidate.payload.proposedInCommand === true ? "pitch" : null;
}

function countPhrase(kind: ManagerWeeklyPlanKind, count: number) {
  return `${SECTION_LABELS[kind].verb.toLowerCase()} ${count === 1 ? "this one" : `these ${count}`}`;
}

/**
 * The weekly plan Duder offers: a bounded, ordered list of drafts that already
 * wait for a person. Building it never creates, approves, or sends anything.
 */
export function buildManagerWeeklyPlan(input: { candidates: ManagerWeeklyPlanCandidate[]; now?: Date }) {
  const now = input.now ?? new Date();
  const buckets: Record<ManagerWeeklyPlanKind, ManagerWeeklyPlanItem[]> = { pitch: [], follow_up: [], post: [] };
  const ordered = [...input.candidates].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.approvalId.localeCompare(b.approvalId));
  const seen = new Set<string>();
  for (const candidate of ordered) {
    if (seen.has(candidate.approvalId)) continue;
    seen.add(candidate.approvalId);
    const kind = classifyWeeklyPlanApproval(candidate);
    if (kind) buckets[kind].push({ revision: candidate.revision, contentHash: candidate.contentHash, approvalId: candidate.approvalId, kind, title: candidate.title, ownerOnly: kind === "post" });
  }
  const sections = (Object.keys(MANAGER_WEEKLY_PLAN_LIMITS) as ManagerWeeklyPlanKind[]).map((kind): ManagerWeeklyPlanSection => {
    const limit = MANAGER_WEEKLY_PLAN_LIMITS[kind];
    return { kind, label: SECTION_LABELS[kind].heading, limit, items: buckets[kind].slice(0, limit), later: Math.max(0, buckets[kind].length - limit) };
  });
  const phrases = sections.filter((section) => section.items.length).map((section) => countPhrase(section.kind, section.items.length));
  const headline = phrases.length
    ? `${phrases.join(", ")}.`.replace(/^./, (letter) => letter.toUpperCase())
    : "Nothing is waiting for your approval this week.";
  return {
    version: MANAGER_WEEKLY_PLAN_VERSION,
    generatedAt: now.toISOString(),
    headline,
    draftsOnly: true as const,
    sections,
    approvalIds: sections.flatMap((section) => section.items.map((item) => item.approvalId))
  };
}

export type ManagerWeeklyPlan = ReturnType<typeof buildManagerWeeklyPlan>;

export function managerQuestionAsksForWeeklyPlan(question: string) {
  return /\b(weekly plan|plan (?:for )?(?:my|our|the|this) week|this week['’]?s plan|what should (?:we|i) (?:pitch|do) this week|week ahead plan)\b/i.test(question);
}
