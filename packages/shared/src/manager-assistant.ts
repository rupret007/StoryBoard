import { z } from "zod";
import { bookingStageLabel } from "./booking-stage-labels";
import type { StructuredCommandIntent } from "./schemas/command-execute";

/** Starter prompts for the global Ask Manager drawer. */
export const ASK_MANAGER_STARTERS = [
  "What's our next show?",
  "What do we make on the next show?",
  "Which songs are missing lyrics?",
  "Who hasn't replied in 7 days?",
  "Add a rehearsal Thursday",
  "Draft a venue follow-up",
  "What's in the booking pipeline?"
] as const;

/**
 * Ask Manager reads that stay ahead of a rehearsal lookup.
 * Show, deal, lyric, and money questions must not become `next_rehearsal`.
 */
export const ASK_MANAGER_INTENTS_BEFORE_REHEARSAL = ["money", "missing_lyrics", "next_show_deal", "next_show"] as const;

const nextShowQuestion = /\bnext (?:confirmed )?(?:show|gig)\b/i;
const nextRehearsalQuestion = /\b(?:next|upcoming)\s+(?:rehearsals?|practices?)\b|\b(?:rehearsal|practice)\s+schedules?\b|\b(?:when|what time)\b[^?\n]{0,80}\b(?:rehearsals?|practices?)\b(?!\s+(?:the|a|an|our|some|scales|songs|parts|licks|solos|chops|riffs|tunes|music)\b)/i;
const openTasksQuestion = /\b(?:open|overdue|band) tasks?\b|\btasks? (?:are|is) (?:still )?open\b|\bwhat(?:'s| is) overdue\b|\bwhat do we (?:still )?need to do\b/i;
const bookingPipelineQuestion = /\b(?:booking pipeline|pipeline health|booking health|summarize booking)\b|\bpipeline\b|\bstage counts?\b/i;
/** Booking holds as a noun. "Who holds the keys" and "payout for the hold" stay out. */
const holdsQuestion = /\b(?:on hold|active holds?|expiring holds?|(?:what|which|any|our|my|current|open) holds?|holds? (?:do|are|need|expir))\b/i;
const dealHoldVerb = "add|create|make|update|delete|remove|archive|release|confirm|cancel|send|email|e-mail|text|sms|book|place|extend|drop";
const dealHoldNoun = "deals?|holds?|bookings?|opportunit(?:y|ies)|pipelines?";
const infoQuestion = /^(?:how many|how much|which|what|who|when|where|why)\b/i;
const politeLead = "^(?:(?:please|kindly)\\s+)?(?:(?:can|could|would)\\s+you\\s+(?:please\\s+)?)?(?:please\\s+)?(?:mind\\s+)?";
const leadingHoldChange = new RegExp(`${politeLead}(?:renew(?:ing)?|reply(?:ing)?|reset(?:ting)?|put(?:ting)?|confirming|releasing|archiving|updating|cancelling|canceling|sending|emailing|texting|placing|extending|dropping|adding|creating|deleting|removing|making)\\b`, "i");
const holdDateCommand = new RegExp(`${politeLead}hold\\s+(?:(?:the|a|this|that)\\s+)?date\\b`, "i");
const holdCalendarCommand = new RegExp(`${politeLead}hold\\s+(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}|\\d{1,2}(?:st|nd|rd|th)\\b|\\d{4}-\\d{2}-\\d{2})\\b`, "i");
const pipelineColonCommand = /\bpipeline\s*:\s*(?:add|create|update|delete|remove|archive|reset|drop|cancel|confirm)\b/i;
const invoiceQuestion = /\b(?:invoices?|bills?)\b/i;
const unansweredQuestion = /\b(?:haven't|hadn't|hasn't|not|never) (?:yet )?(?:replied|responded|heard back)|\b(?:no repl(?:y|ies)|no response|unanswered|gone quiet)\b/i;
const inviteQuestion = /\b(?:pending invites|outstanding (?:band )?invites|who has(?:n't| not) accepted(?: their| an)? invite)\b/i;
const recordWrite = /^(?:(?:please|kindly)\s+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:add|create|make|schedule|draft|record|book|cancel|delete|remove|complete|finish|mark|start|begin|resume|unblock|block|move|reschedule|postpone|update|change|clear|assign|set)\b/i;

function askText(question: string) {
  return question.replaceAll("’", "'").replace(/[?!.]+$/, "").trim();
}

/**
 * A create, complete, delete, cancel, or reschedule request.
 * Read intents stay behind this so chat can review the change instead of answering a list.
 */
export function asksToChangeRecords(question: string): boolean {
  const value = askText(question);
  return Boolean(value) && recordWrite.test(value);
}

/**
 * A request to add, change, release, confirm, cancel, or send a deal or hold.
 * Read-only booking and hold answers stay behind this.
 */
export function asksToChangeDealOrHold(question: string): boolean {
  const value = askText(question);
  if (!value) return false;
  // "How many deals did we drop?" and "What holds should we release?" are reads.
  if (infoQuestion.test(value)) return false;
  const noun = new RegExp(`\\b(?:${dealHoldNoun})\\b`, "i");
  if (holdDateCommand.test(value) || holdCalendarCommand.test(value) || pipelineColonCommand.test(value)) return true;
  if (leadingHoldChange.test(value) && noun.test(value)) return true;
  const verbThenNoun = new RegExp(`\\b(?:${dealHoldVerb})\\b(?:\\s+\\S+){0,5}\\s+(?:a |an |the |our |this |that |my )?(?:${dealHoldNoun})\\b`, "i");
  const nounThenVerb = new RegExp(`\\b(?:${dealHoldNoun})\\b(?:\\s+\\S+){0,4}\\s+(?:${dealHoldVerb})\\b`, "i");
  if (verbThenNoun.test(value) || nounThenVerb.test(value)) return true;
  return asksToChangeRecords(value) && noun.test(value);
}

/**
 * A lookup for the band's next rehearsal or practice.
 * Creating, cancelling, or moving a rehearsal stays false so chat can keep that request.
 * "When should we practice scales?" is practice as a verb, not the rehearsal schedule.
 */
export function asksAboutNextRehearsal(question: string): boolean {
  const value = askText(question);
  if (!value || asksToChangeRecords(value)) return false;
  if (unansweredQuestion.test(value) || inviteQuestion.test(value)) return false;
  if (nextShowQuestion.test(value)) return false;
  if (/\b(?:lyrics|lyric docs?)\b/i.test(value) && /\b(?:missing|need|needs|needed|without|lacking)\b/i.test(value)) return false;
  if (/\b(?:average|avg|typical)\b/i.test(value) && /\b(?:show|gig|settlements?|earnings?|gross|net|make)\b/i.test(value)) return false;
  return nextRehearsalQuestion.test(value);
}

/**
 * A read of this band's open tasks.
 * Creating, completing, or deleting a task stays false so that request is not answered as a list.
 */
export function asksAboutOpenTasks(question: string): boolean {
  const value = askText(question);
  if (!value || asksToChangeRecords(value)) return false;
  if (invoiceQuestion.test(value)) return false;
  if (nextShowQuestion.test(value) || asksAboutNextRehearsal(value)) return false;
  return openTasksQuestion.test(value);
}

/**
 * A read of this band's booking pipeline: stage counts and next steps.
 * Adding, updating, archiving, sending, or confirming a deal stays false.
 */
export function asksAboutBookingPipeline(question: string): boolean {
  const value = askText(question);
  if (!value || asksToChangeRecords(value) || asksToChangeDealOrHold(value)) return false;
  if (invoiceQuestion.test(value) || nextShowQuestion.test(value)) return false;
  if (asksAboutNextRehearsal(value) || asksAboutOpenTasks(value) || asksAboutHolds(value)) return false;
  return bookingPipelineQuestion.test(value);
}

/**
 * A read of this band's active and expiring holds.
 * Releasing, confirming, cancelling, emailing, or texting a hold stays false.
 */
export function asksAboutHolds(question: string): boolean {
  const value = askText(question);
  if (!value || asksToChangeRecords(value) || asksToChangeDealOrHold(value)) return false;
  if (invoiceQuestion.test(value) || nextShowQuestion.test(value)) return false;
  if (unansweredQuestion.test(value) || inviteQuestion.test(value)) return false;
  if (asksAboutNextRehearsal(value) || asksAboutOpenTasks(value)) return false;
  return holdsQuestion.test(value);
}

const publishLead = "^(?:(?:please|kindly)\\s+)?(?:(?:can|could|would)\\s+you\\s+(?:please\\s+)?)?(?:please\\s+)?";
const directPublish = new RegExp(`${publishLead}(?:post|publish|upload)\\b`, "i");
const scheduleOrShare = new RegExp(`${publishLead}(?:schedule|share)\\b`, "i");
const createSocial = new RegExp(`${publishLead}(?:create|draft|make)\\b`, "i");
const socialNoun = /\b(?:posts?|clips?|reels?|stories|story|social|tiktok|instagram|facebook|youtube|captions?|shorts?)\b/i;
const socialStatusQuestion = /\b(?:social status|last (?:public )?post|last time we posted|when did we (?:last )?post|days? dark|been dark|promotion kits?|promo kits?|did it post|stuck receipts?|pending social|social approvals?|on social|our social)\b/i;
const socialChannel = /\b(?:instagram|facebook|tiktok|youtube|reels?|stories)\b/i;
const socialChannelAsk = /\b(?:posts?|posted|posting|status|dark|approvals?|stuck|schedule|scheduled|receipts?)\b/i;

/**
 * A request to publish, schedule, or upload a social post.
 * Reads such as "when did we last post" stay false.
 */
export function asksToPublishOrSchedule(question: string): boolean {
  const value = askText(question);
  if (!value || infoQuestion.test(value)) return false;
  if (/^(?:did|has|have|do|does)\b/i.test(value)) return false;
  if (directPublish.test(value)) return true;
  if (scheduleOrShare.test(value) && socialNoun.test(value)) return true;
  return createSocial.test(value) && socialNoun.test(value);
}

/**
 * A read of this band's social records: last public post, approvals, receipts, and promotion kit.
 * Publishing or scheduling stays on {@link asksToPublishOrSchedule}. Next-show questions stay false.
 */
export function asksAboutSocialStatus(question: string): boolean {
  const value = askText(question);
  if (!value || asksToPublishOrSchedule(value) || asksToChangeRecords(value)) return false;
  if (nextShowQuestion.test(value)) return false;
  if (socialStatusQuestion.test(value)) return true;
  if (/\bhow(?:'s| is) (?:our |the )?(?:social|instagram|facebook|tiktok|youtube)\b/i.test(value)) return true;
  if (/\bsocial\b/i.test(value) && /\b(?:posts?|approvals?|receipts?|status|dark|stuck|schedule|scheduled|kits?)\b/i.test(value)) return true;
  return socialChannel.test(value) && socialChannelAsk.test(value);
}

export const managerAssistantSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  conversationId: z.string().trim().min(1).max(80).nullable().optional()
}).strict();

export type ManagerAssistantRecord = { id: string; label: string; href: string };

export type ManagerAssistantProposal =
  | { kind: "command"; intent: StructuredCommandIntent; label: string; payload?: Record<string, number> }
  | { kind: "campaign_follow_up"; recipientId: string; label: string }
  | { kind: "quiet_venue_follow_up"; opportunityId: string; label: string }
  | { kind: "recommendation"; recommendationId: string; label: string };

export type ManagerAssistantMode = "deterministic" | "openai" | "command" | "chat";

export type ManagerAssistantResponse = {
  bookingPlan?: import("./booking-request").BookingPlan & { bandName: string };
  answer: string;
  mode: ManagerAssistantMode;
  records: ManagerAssistantRecord[];
  proposals: ManagerAssistantProposal[];
  suggestGrokBot: boolean;
  /** research for outside lookup; other for a call or anything that is not a lookup. */
  grokKind: "research" | "other";
  conversationId: string | null;
};

const DEVELOPER_LABEL = /\b(?:gmail|cal|calendar|drive|bit|tm|bandsintown|ticketmaster)\s*:/i;

export function grokHandoffSummary(question: string, answer: string): string {
  return `Question: ${question.trim()}\n\nDuder: ${answer.trim()}`.trim().slice(0, 2000);
}

function readable(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || DEVELOPER_LABEL.test(trimmed)) return null;
  return trimmed;
}

function finiteCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function approvalHref(id: string) {
  return `/approvals#approval-${encodeURIComponent(id)}`;
}

/**
 * Human reply for a command run. Drops provider mode maps and other developer labels.
 */
export function presentCommandResult(payload: { intent?: unknown; result?: unknown }): { answer: string; records: ManagerAssistantRecord[] } {
  const intent = typeof payload.intent === "string" ? payload.intent : "unknown";
  const result = payload.result && typeof payload.result === "object" && !Array.isArray(payload.result)
    ? payload.result as Record<string, unknown>
    : {};
  const records: ManagerAssistantRecord[] = [];
  const approvalId = readable(result["approvalId"]);
  if (approvalId) records.push({ id: approvalId, label: "Review the draft in Approvals", href: approvalHref(approvalId) });
  const note = readable(result["note"]) ?? readable(result["message"]);

  if (intent === "list_pending_approvals") {
    const rows = Array.isArray(result["pendingApprovals"]) ? result["pendingApprovals"] : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      const id = readable(item["id"]);
      const label = readable(item["title"]) ?? "Approval";
      if (id) records.push({ id, label, href: approvalHref(id) });
    }
    const shown = finiteCount(result["count"]) ?? rows.length;
    return {
      answer: shown === 0 ? "Nothing is waiting in Approvals." : `${shown} approval${shown === 1 ? "" : "s"} waiting for a person.`,
      records
    };
  }

  if (intent === "list_overdue_tasks") {
    const count = finiteCount(result["count"]) ?? (Array.isArray(result["overdueTasks"]) ? result["overdueTasks"].length : 0);
    return {
      answer: count === 0 ? "No tasks are overdue." : `${count} task${count === 1 ? " is" : "s are"} overdue.`,
      records: [{ id: "tasks", label: "Open tasks", href: "/tasks" }]
    };
  }

  if (intent === "list_stale_followups") {
    const days = finiteCount(result["days"]) ?? 7;
    const count = finiteCount(result["count"]) ?? 0;
    return {
      answer: count === 0
        ? `Nobody on the follow-up list has gone quiet for ${days} days.`
        : `${count} follow-up${count === 1 ? " has" : "s have"} been quiet for ${days} days.`,
      records: [{ id: "tasks", label: "Open tasks", href: "/tasks" }]
    };
  }

  if (intent === "booking_pipeline_health") {
    const counts = result["stageCounts"] && typeof result["stageCounts"] === "object" ? result["stageCounts"] as Record<string, unknown> : {};
    const parts = Object.entries(counts).flatMap(([stage, value]) => typeof value === "number" ? [`${bookingStageLabel(stage)} ${value}`] : []);
    const total = finiteCount(result["total"]);
    return {
      answer: parts.length
        ? `Booking pipeline${total != null ? ` (${total})` : ""}: ${parts.join(", ")}.`
        : "The booking pipeline has no stage counts yet.",
      records: [{ id: "booking", label: "Open the booking pipeline", href: "/booking" }]
    };
  }

  if (intent === "rank_venues_by_fit") {
    const ranked = Array.isArray(result["rankedVenues"]) ? result["rankedVenues"] : [];
    const names: string[] = [];
    for (const row of ranked.slice(0, 8)) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      const id = readable(item["id"]);
      const name = readable(item["name"]);
      if (!name) continue;
      names.push(name);
      if (id) records.push({ id, label: name, href: `/venues?venue=${encodeURIComponent(id)}` });
    }
    return {
      answer: names.length ? `Venues by fit: ${names.join(", ")}.` : "No venues are stored for this band yet.",
      records
    };
  }

  if (intent === "draft_venue_outreach" || intent === "draft_release_checklist") {
    const skipped = Array.isArray(result["skippedVenues"]) ? result["skippedVenues"] : [];
    for (const row of skipped) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      const id = readable(item["venueId"]);
      const name = readable(item["name"]);
      if (!id || !name) continue;
      const contactId = readable(item["contactId"]);
      const href = `/contacts?venue=${encodeURIComponent(id)}`;
      records.push(contactId
        ? { id, label: `Add a working email for ${name}`, href: `${href}&contact=${encodeURIComponent(contactId)}` }
        : { id, label: `Add a contact for ${name}`, href });
    }
    return {
      answer: note ?? "The draft is waiting in Approvals. Nothing is sent until a person approves it.",
      records
    };
  }

  if (intent === "research_booking_intel" || intent === "enqueue_research_refresh") {
    return {
      answer: note ?? "I checked this band’s records. Outside research can go to Grok Bot after an owner approves.",
      records: records.length ? records : [{ id: "grok-bot", label: "Grok Bot handoffs", href: "/grok-bot" }]
    };
  }

  if (intent === "unknown") {
    return { answer: "I can answer from this band's records, or you can confirm an action. Nothing is sent on its own.", records };
  }

  return { answer: note ?? "Done. Open the linked records to review.", records };
}

export function commandNeedsConfirmation(intent: StructuredCommandIntent): boolean {
  return intent === "draft_venue_outreach" || intent === "draft_release_checklist" || intent === "enqueue_research_refresh";
}

export function commandConfirmationCopy(intent: StructuredCommandIntent): { answer: string; label: string } {
  if (intent === "draft_venue_outreach") {
    return {
      answer: "I can prepare venue follow-up drafts for Approvals. Nothing is emailed until a person approves the draft.",
      label: "Prepare venue follow-up drafts"
    };
  }
  if (intent === "draft_release_checklist") {
    return {
      answer: "I can prepare a release checklist draft. It stays in Approvals until someone accepts it.",
      label: "Prepare the release checklist"
    };
  }
  return {
    answer: "I can queue a research refresh. It does not contact venues or send email.",
    label: "Queue a research refresh"
  };
}

function realKey(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === "replace-me") return null;
  return trimmed;
}

/**
 * OpenAI SDK options.
 * A custom LLM_BASE_URL uses only LLM_API_KEY. A blank key stays unconfigured
 * and must not fall back to OPENAI_API_KEY, or that secret would be sent to the other host.
 * With no custom base URL, LLM_API_KEY still wins and the SDK keeps its default host.
 */
export function openAiCompatibleClientOptions(env: {
  LLM_BASE_URL?: string | null | undefined;
  LLM_API_KEY?: string | null | undefined;
  OPENAI_API_KEY?: string | null | undefined;
}): { apiKey: string | null; baseURL?: string } {
  const baseURL = env.LLM_BASE_URL?.trim() || undefined;
  if (baseURL) {
    return { apiKey: realKey(env.LLM_API_KEY), baseURL };
  }
  return { apiKey: realKey(env.LLM_API_KEY) ?? realKey(env.OPENAI_API_KEY) };
}

/** Manager, assistant, and caption model. LLM_MODEL, then OPENAI_MANAGER_MODEL, then OPENAI_MODEL. */
export function managerLlmModel(env: {
  LLM_MODEL?: string | null | undefined;
  OPENAI_MANAGER_MODEL?: string | null | undefined;
  OPENAI_MODEL?: string | null | undefined;
}, fallback = "gpt-5.6-terra"): string {
  return env.LLM_MODEL?.trim() || env.OPENAI_MANAGER_MODEL?.trim() || env.OPENAI_MODEL?.trim() || fallback;
}

/** Feature-specific model. LLM_MODEL overrides it; otherwise the feature's own setting is unchanged. */
export function scopedLlmModel(env: { LLM_MODEL?: string | null | undefined }, configured: string | null | undefined, fallback: string): string {
  return env.LLM_MODEL?.trim() || configured?.trim() || fallback;
}
