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
  unansweredDays?: number;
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
export function pitchWindowDays(input: string): number | null {
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");
  const count = /^(?:what about |how about |make it )?(\d+|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (days?|weeks?)[?!.]?$/.exec(text);
  if (!count) return null;
  const number = count[1]!;
  const words = ["a","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve"];
  const amount = number === "a" ? 1 : /^\d+$/.test(number) ? Number(number) : words.indexOf(number);
  return amount * (count[2]!.startsWith("week") ? 7 : 1);
}
