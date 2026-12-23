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

/** A short continuation of the current unanswered-pitch question. No new action or subject. */
export function pitchWindowDays(input: string): number | "clarify" | null {
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");
  const count = /^(?:what about |how about |make it )?(?:(?:the )?(?:last|past) )?([a-z]+|[+-]?\d+(?:\.\d+)?) (days?|weeks?|months?|years?)[?!.]?$/i.exec(text);
  if (!count) return null;
  const number = count[1]!;
  const unit = count[2]!;
  if (!/^(day|week)/.test(unit)) return "clarify";
  const words = ["a","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve"];
  const amount = number === "a" ? 1 : /^\d+$/.test(number) ? Number(number) : words.indexOf(number);
  const days = amount * (unit.startsWith("week") ? 7 : 1);
  return days >= 1 && days <= 365 ? days : "clarify";
}
