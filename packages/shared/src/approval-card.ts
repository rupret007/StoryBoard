import { z } from "zod";
import { approvalDecisionSchema, type ApprovalExecutionState } from "./approval-envelope";
import type { GuardrailReport } from "./outreach-guardrails";

export type ApprovalCardReference = { approvalId: string; revision: number };
export type ApprovalMessage = { to: string; subject: string; body: string };
export type ApprovalCard = ApprovalCardReference & {
  artistId: string;
  contentHash: string;
  status: string;
  executionState: ApprovalExecutionState;
  delivery: "sent" | "pending" | "uncertain" | "failed" | "simulated" | "drafted" | "none";
  message: ApprovalMessage;
  mailbox: string;
  mailboxChanged: boolean;
  threadId: string | null;
  recipientLocked: boolean;
  canReadHistory: boolean;
  canEdit: boolean;
  canDecide: boolean;
  canSend: boolean;
  report: Pick<GuardrailReport, "verdict" | "findings">;
};

const binding = approvalDecisionSchema.pick({ expectedRevision: true, contentHash: true, idempotencyKey: true })
  .extend({ mailbox: z.string().min(1).max(500) });
export const approvalCardMutation = z.discriminatedUnion("decision", [
  binding.extend({ decision: z.literal("edit"), to: z.email().max(320),
    subject: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/), body: z.string().min(1).max(10000) }).strict(),
  binding.extend({ decision: approvalDecisionSchema.shape.decision }).strict()
]);

export type ApprovalCardMutation = z.infer<typeof approvalCardMutation>;
