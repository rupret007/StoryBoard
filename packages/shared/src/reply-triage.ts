/**
 * One queue for every booking reply, wherever it came from: replies to pitch
 * campaigns (Gmail sync, or the simulated mailbox in dev/test) and replies the
 * booking agent read. Pure functions; the API feeds them stored rows.
 *
 * Nothing here sends. A reply draft is only ever prepared as an approval.
 */

export const REPLY_TRIAGE_CATEGORIES = [
  "yes", "offer", "date", "interested", "needs_info", "unknown", "bounce", "decline", "opt_out", "out_of_office", "automated"
] as const;
export type ReplyTriageCategory = (typeof REPLY_TRIAGE_CATEGORIES)[number];
export type ReplyTriageState = "needs_you" | "waiting" | "handled";
export type ReplyTriageSource = "campaign" | "agent";

/** Show at most this many replies in "Needs you"; the rest are counted. */
export const REPLY_TRIAGE_LIMIT = 25;

const CATEGORY: Record<ReplyTriageCategory, { priority: number; label: string; nextStep: string; needsPerson: boolean }> = {
  yes: { priority: 100, label: "Said yes", nextStep: "They said yes. Confirm the date and details before anything is booked.", needsPerson: true },
  offer: { priority: 98, label: "Offer", nextStep: "Check the offer terms and decide.", needsPerson: true },
  date: { priority: 92, label: "Suggested a date", nextStep: "Check the calendar, then answer the date.", needsPerson: true },
  interested: { priority: 90, label: "Interested", nextStep: "Reply with open dates and details.", needsPerson: true },
  needs_info: { priority: 85, label: "Question", nextStep: "Send what they asked for.", needsPerson: true },
  unknown: { priority: 70, label: "Unclear", nextStep: "Read it and decide what it is.", needsPerson: true },
  bounce: { priority: 50, label: "Bounced", nextStep: "The address bounced. Find a better contact.", needsPerson: true },
  decline: { priority: 30, label: "Passed", nextStep: "They passed. Close the booking or note when to try again.", needsPerson: true },
  opt_out: { priority: 0, label: "Opted out", nextStep: "Recorded. StoryBoard will not pitch them again.", needsPerson: false },
  out_of_office: { priority: 0, label: "Out of office", nextStep: "No action needed.", needsPerson: false },
  automated: { priority: 0, label: "Automatic message", nextStep: "No action needed.", needsPerson: false }
};

export function replyTriageCategoryLabel(category: ReplyTriageCategory) {
  return CATEGORY[category].label;
}

export type CampaignReplyInput = {
  id: string;
  intent: "interested" | "offer" | "needs_info" | "decline" | "out_of_office" | "unknown" | null;
  processingStatus: "unread" | "reviewed" | "archived";
  /** "waiting": an answer approval is open; "answered": an answer approval already ran. */
  answer: "none" | "waiting" | "answered";
  proposedDate?: Date | string | null;
};

export type AgentReplyInput = {
  id: string;
  classification:
    | "yes" | "no" | "counter_offer" | "needs_info" | "offered_date" | "opt_out" | "out_of_office" | "unknown"
    | "auto_reply" | "bounce_hard" | "bounce_soft" | "unknown_empty";
  status:
    | "new" | "pending_negotiation" | "confirmed" | "hold_released" | "auto_answered" | "answer_drafted"
    | "approval_requested" | "escalated" | "opted_out" | "ignored";
  escalated: boolean;
};

export type ReplyTriageDecision = {
  category: ReplyTriageCategory;
  state: ReplyTriageState;
  priority: number;
  nextStep: string;
};

function decide(category: ReplyTriageCategory, state: ReplyTriageState, bump = 0, nextStep?: string): ReplyTriageDecision {
  const info = CATEGORY[category];
  const finalState = state === "needs_you" && !info.needsPerson ? "handled" : state;
  return {
    category,
    state: finalState,
    priority: finalState === "needs_you" ? info.priority + bump : 0,
    nextStep: finalState === "waiting" ? "A reply is waiting in Approvals." : nextStep ?? info.nextStep
  };
}

export function triageCampaignReply(reply: CampaignReplyInput): ReplyTriageDecision {
  const category: ReplyTriageCategory =
    reply.intent === null ? "unknown"
      : reply.intent === "interested" && reply.proposedDate ? "date"
        : reply.intent;
  if (reply.answer === "waiting") return decide(category, "waiting");
  if (reply.answer === "answered" || reply.processingStatus !== "unread") return decide(category, "handled");
  return decide(category, "needs_you");
}

const AGENT_CATEGORY: Record<AgentReplyInput["classification"], ReplyTriageCategory> = {
  yes: "yes", no: "decline", counter_offer: "offer", needs_info: "needs_info", offered_date: "date", opt_out: "opt_out",
  out_of_office: "out_of_office", unknown: "unknown", auto_reply: "automated", bounce_hard: "bounce", bounce_soft: "automated",
  unknown_empty: "automated"
};

export function triageAgentReply(reply: AgentReplyInput): ReplyTriageDecision {
  const category = AGENT_CATEGORY[reply.classification];
  switch (reply.status) {
    case "approval_requested":
      return decide(category, "waiting");
    case "confirmed": case "hold_released": case "auto_answered": case "opted_out": case "ignored":
      return decide(category, "handled");
    case "answer_drafted":
      return decide(category === "automated" ? "unknown" : category, "needs_you", 2, "An answer is drafted. Read it before it goes anywhere.");
    default:
      return decide(category, "needs_you", reply.escalated || reply.status === "escalated" ? 3 : 0);
  }
}

export type ReplyTriageItem = ReplyTriageDecision & {
  source: ReplyTriageSource;
  id: string;
  from: string;
  subject: string;
  snippet: string;
  receivedAt: string;
  href: string;
  /** Campaign replies a person still owes an answer can get a prepared reply. */
  canPrepareReply: boolean;
  /** How the reply was read and where it goes. Owner-routed replies get no suggested answer. */
  intent?: "yes" | "maybe" | "no" | "question" | "counter" | "unclear";
  confidence?: number | null;
  route?: "suggest" | "owner";
  routeReasons?: string[];
};

export type ReplyTriageQueue = {
  needsYou: ReplyTriageItem[];
  /** Needs-you replies past the limit. Counted, never dropped silently. */
  hiddenCount: number;
  waiting: ReplyTriageItem[];
  handledCount: number;
};

/** Most important first; within a category the reply that has waited longest. */
export function buildReplyTriage(items: readonly ReplyTriageItem[], limit = REPLY_TRIAGE_LIMIT): ReplyTriageQueue {
  const cap = Math.max(1, Math.min(REPLY_TRIAGE_LIMIT, Math.floor(limit)));
  const needs = items
    .filter((item) => item.state === "needs_you")
    .sort((a, b) => b.priority - a.priority || a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  const waiting = items
    .filter((item) => item.state === "waiting")
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
  return {
    needsYou: needs.slice(0, cap),
    hiddenCount: Math.max(0, needs.length - cap),
    waiting,
    handledCount: items.filter((item) => item.state === "handled").length
  };
}

const STARTER_LINES: Partial<Record<ReplyTriageCategory, string>> = {
  yes: "Great to hear. Before we lock it in, could you confirm the date, set times, load-in and the terms you have in mind?",
  offer: "Thanks for the offer. We're looking it over and will come back to you shortly with any questions.",
  date: "Thanks for suggesting a date. Let me check with everyone and get right back to you.",
  interested: "Glad it's a fit. Here are a few dates that work for us: [add dates]. Happy to send anything else you need.",
  needs_info: "Happy to help. [Answer their question here.]",
  unknown: "Thanks for the note. [Write your answer here.]",
  decline: "Thanks for letting us know. We'd love to be considered for a future date."
};

/** Neutral starting point when no suggested reply is stored. A person edits it before approving. */
export function replyStarterDraft(
  category: ReplyTriageCategory,
  values: { contactName?: string | null; artistName: string; subject?: string | null }
): { subject: string; body: string } | null {
  const line = STARTER_LINES[category];
  if (!line) return null;
  const original = values.subject?.trim().replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "") || `Booking — ${values.artistName}`;
  const greeting = values.contactName?.trim() ? `Hi ${values.contactName.trim()},` : "Hi,";
  return { subject: `Re: ${original}`, body: `${greeting}\n\n${line}\n\nThanks,\n${values.artistName}` };
}

/** True when a starter answer exists for this kind of reply. */
export function replyCanBeAnswered(category: ReplyTriageCategory) {
  return STARTER_LINES[category] !== undefined;
}
