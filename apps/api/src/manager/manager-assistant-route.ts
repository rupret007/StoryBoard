import { asksToChangeDealOrHold, asksToChangeRecords, type StructuredCommandIntent } from "@storyboard/shared";
import { managerQuestionAsksForWeeklyPlan } from "./manager-plan";
import { askIntent } from "./ask-storyboard-answer";

export type AssistantRoutePlan = {
  route: "weekly_plan" | "ask" | "command" | "chat" | "outside";
  commandIntent: StructuredCommandIntent | null;
  commandPayload?: Record<string, number>;
  suggestGrokBot: boolean;
  grokKind: "research" | "other";
};

const outsideCall = /\b(call|phone|ring)\b/i;
const outsideWeb = /\b(website|online|on the web|search the web|google|look\s*up|lookup)\b/i;

/**
 * Pick ask, a structured command, manager chat, or an outside handoff.
 * Draft and research writes stay as confirmation cards; this function does not execute them.
 */
export function classifyManagerAssistant(message: string): AssistantRoutePlan {
  const text = message.trim();
  const lowered = text.toLowerCase();
  const asked = askIntent(text);
  if (asked.kind === "festivals" || asked.kind === "booking_request") return { route:"ask", commandIntent:null, suggestGrokBot:false, grokKind:"research" };
  const grokKind = outsideCall.test(text) ? "other" as const : "research" as const;
  let suggestGrokBot = outsideCall.test(text) || outsideWeb.test(text);
  if (managerQuestionAsksForWeeklyPlan(text) && !suggestGrokBot && !/^(?:please\s+)?(?:remember|note|save|keep in mind)\b/i.test(text)) {
    return { route: "weekly_plan", commandIntent: null, suggestGrokBot: false, grokKind };
  }
  const command = matchCommand(lowered, text);
  if (command) {
    if (command.intent === "research_booking_intel" || command.intent === "enqueue_research_refresh") suggestGrokBot = true;
    return {
      route: "command",
      commandIntent: command.intent,
      ...(command.payload ? { commandPayload: command.payload } : {}),
      suggestGrokBot,
      grokKind
    };
  }
  if (asked.kind !== "overview") return { route: "ask", commandIntent: null, suggestGrokBot, grokKind };
  if (suggestGrokBot && !/^(?:please\s+)?(?:add|create|schedule|draft|record)\b/i.test(text)) {
    return { route: "outside", commandIntent: null, suggestGrokBot: true, grokKind };
  }
  if (/[?]/.test(text) || /^(what|who|when|where|how|which|is |are |do |does |can )\b/i.test(text)) {
    return { route: "ask", commandIntent: null, suggestGrokBot, grokKind };
  }
  return { route: "chat", commandIntent: null, suggestGrokBot, grokKind };
}

function matchCommand(text: string, original: string): { intent: StructuredCommandIntent; payload?: Record<string, number> } | null {
  if (askIntent(original).kind === "social_status") return null;
  if (text.includes("draft") && (text.includes("email") || text.includes("outreach") || text.includes("venue"))) {
    return { intent: "draft_venue_outreach" };
  }
  if (text.includes("approval") || text.includes("needs approval") || text.includes("approve today")) {
    return { intent: "list_pending_approvals" };
  }
  if (text.includes("release") && text.includes("checklist")) return { intent: "draft_release_checklist" };
  if (text.includes("enqueue") && (text.includes("research") || text.includes("refresh"))) return { intent: "enqueue_research_refresh" };
  if (
    (text.includes("pipeline") || text.includes("booking health") || text.includes("summarize booking"))
    && askIntent(original).kind !== "booking_pipeline"
    && !asksToChangeRecords(original)
    && !asksToChangeDealOrHold(original)
  ) return { intent: "booking_pipeline_health" };
  if (text.includes("venue") && (text.includes("rank") || text.includes("fit") || text.includes("driving") || text.includes("distance"))) {
    return { intent: "rank_venues_by_fit" };
  }
  if (text.includes("overdue") && !/\b(?:invoices?|bills?)\b/.test(text) && askIntent(original).kind !== "open_tasks" && !asksToChangeRecords(original)) {
    return { intent: "list_overdue_tasks" };
  }
  if (text.includes("follow up") || text.includes("follow-up") || text.includes("stale")) {
    const days = Number(/\b(\d{1,3})\b/.exec(text)?.[1] ?? 7);
    return { intent: "list_stale_followups", payload: { days: Math.max(1, Math.min(365, Number.isFinite(days) ? days : 7)) } };
  }
  if (
    text.includes("research") || text.includes("bandsintown") || text.includes("ticketmaster")
    || text.includes("show calendar") || text.includes("events in")
  ) {
    return { intent: "research_booking_intel" };
  }
  return null;
}
