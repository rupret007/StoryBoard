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
