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
  marketPitch?: Pick<import("./market-pitch-desk").MarketPitchDesk, "state" | "stateDetail" | "venues" | "incomplete"> & { city: string };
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

/** Parse the entire minimum age, never just the last part of a number or comparison. */
export function pitchWindowDays(input: string): number | "clarify" | null {
  const text = stripDuderGreeting(input).toLowerCase().replace(/\s+/g, " ").replace(/[?!.]+$/, "").trim()
    .replace(/^(?:what about|how about|make it) /, "");
  const match = /^(?:(?:in|for|after) |over (?=(?:the |this )?(?:last|past) ))?(?:((?:(?:the|this) )?(?:last|past)|at least) )?(?:([a-z]+|[+-]?\d+(?:\.\d+)?) )?(days?|weeks?|months?|years?)(?: or more)?$/.exec(text);
  if (!match) {
    // A duration with an unsupported comparison needs a correction. Leave other subjects alone.
    const duration = /^(?:in|for|after|over|under|within|less|more|fewer|at|up|the|this|last|past|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+(?:ty|teen)|[+-]?\d+)\b/.test(text);
    return duration && /\b(?:days?|weeks?|months?|years?)(?: ago| or less| or more)?$/.test(text) ? "clarify" : null;
  }
  const [, modifier, count, unit] = match;
  const implied = modifier && /(?:last|past)$/.test(modifier) && (unit === "week" || unit === "day");
  const number = count ?? (implied ? "one" : "");
  const words = ["a","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve"];
  const amount = number === "a" ? 1 : /^\d+$/.test(number) ? Number(number) : words.indexOf(number);
  const days = amount * (unit?.startsWith("week") ? 7 : 1);
  if (!unit || !/^(day|week)/.test(unit) || days < 1 || days > 365) return "clarify";
  return days;
}
