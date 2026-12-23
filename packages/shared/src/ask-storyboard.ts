import { stripDuderGreeting } from "./booking-request";
import type { ApprovalCardReference } from "./approval-card";
import { z } from "zod";

export const askStoryBoardSchema = z.object({
  question: z.string().trim().min(1).max(400)
}).strict();

export type AskStoryBoardCitation = { id: string; label: string; href: string };

export type AskStoryBoardProposal =
  | { kind: "campaign_follow_up"; recipientId: string; label: string }
  | { kind: "quiet_venue_follow_up"; opportunityId: string; label: string };

export type AskStoryBoardAnswer = {
  /** null asks for a corrected window without running a search. */
  unansweredDays?: number | null;
  bookingPlan?: import("./booking-request").BookingPlan;
  approvalId?: string;
  approvalCard?: ApprovalCardReference;
  approvalCards?: ApprovalCardReference[];
  bandName: string;
  answer: string;
  citations: AskStoryBoardCitation[];
  proposal: AskStoryBoardProposal | null;
  mode: "deterministic" | "openai";
};

/** Use the same trailing duration for a first pitch question and its short follow-up. */
export function pitchWindow(input: string) {
  const text = stripDuderGreeting(input).toLowerCase().replace(/\s+/g, " ").replace(/[?!.]+$/, "").trim();
  const match = /(?:^| )(?:(?:in|for|after|over) )?(?:((?:(?:the|this) )?(?:last|past)|more than|at least) )?(?:([a-z]+|[+-]?\d+(?:\.\d+)?) )?(days?|weeks?|months?|years?)(?: or more)?$/.exec(text);
  if (!match) return null;
  const subject = text.slice(0, match.index);
  const [, modifier, count, unit] = match;
  // "The last week" implies one. A month has no fixed day count. Never guess a strict cutoff.
  const implied = modifier && /(?:last|past)$/.test(modifier) && (unit === "week" || unit === "day");
  const number = count ?? (implied ? "one" : "");
  const words = ["a","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve"];
  const amount = number === "a" ? 1 : /^\d+$/.test(number) ? Number(number) : words.indexOf(number);
  const days = amount * (unit?.startsWith("week") ? 7 : 1);
  if (modifier === "more than" || !unit || !/^(day|week)/.test(unit) || days < 1 || days > 365) {
    return { subject, days: "clarify" as const };
  }
  return { subject, days };
}

/** Only carry the topic when there is no new question or action. */
export function pitchWindowDays(input: string): number | "clarify" | null {
  const window = pitchWindow(input);
  return window && ["", "what about", "how about", "make it"].includes(window.subject) ? window.days : null;
}
