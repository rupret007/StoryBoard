import { NotFoundException } from "@nestjs/common";
import { outboundEmailBatchPayloadSchema, type ApprovalCard } from "@storyboard/shared";
import type { ApprovalRequest } from "../generated/prisma/client";
import { gmailAction, matchesBinding } from "./approval-content-hash";
import { presentApprovalResponse } from "./approval-response";

export function cardSource(row: ApprovalRequest, owner: boolean) {
  const safe = presentApprovalResponse(row, owner) as ApprovalRequest;
  const parsed = outboundEmailBatchPayloadSchema.safeParse(safe.payload);
  if (!gmailAction(row) || !parsed.success || parsed.data.drafts.length !== 1)
    throw new NotFoundException("Open the full approval for this request.");
  const payload = row.payload as { bookingAgentCompliance?: boolean; quietNudgeFor?: string };
  const { campaign, followUp, bookingReplyId, drafts } = parsed.data;
  const { to, subject, body, threadId, inReplyTo } = drafts[0]!.message;
  return {
    message: { to, subject, body }, threadId: threadId ?? null,
    recipientLocked: Boolean(threadId || inReplyTo || bookingReplyId || campaign || followUp || payload.quietNudgeFor),
    sourceMailbox: followUp?.scheduledMailboxId,
    sendable: row.actionType === "outbound_email_send_batch" || Boolean(campaign && !bookingReplyId),
    editable: !payload.bookingAgentCompliance
  };
}

export function delivery(row: ApprovalRequest): ApprovalCard["delivery"] {
  if (row.executionState === "unknown") return "uncertain";
  if (row.executionState === "failed" || row.status === "failed") return "failed";
  if (["pending", "attempted"].includes(row.executionState)) return "pending";
  if (row.executionState !== "confirmed") return row.status === "executed" ? "uncertain" : "none";
  const result = (row.payload as { executionResult?: { gmailMode?: string; sent?: { status: string; messageId?: string }[];
    drafts?: { draftId?: string; id?: string }[] } }).executionResult;
  if (result?.gmailMode === "mock") return "simulated";
  if (row.status !== "executed" || result?.gmailMode !== "real") return "uncertain";
  if (row.actionType === "outbound_email_batch") {
    const drafts = result.drafts;
    return Array.isArray(drafts) && drafts.length > 0 &&
      drafts.every((entry) => typeof (entry?.draftId ?? entry?.id) === "string" && (entry.draftId ?? entry.id)!.trim())
      ? "drafted" : "uncertain";
  }
  const sent = result.sent;
  return Array.isArray(sent) && sent.length === 1 && sent[0]?.status === "sent" && typeof sent[0].messageId === "string" && sent[0].messageId.trim() ? "sent" : "uncertain";
}

export function projectApprovalCard(row: ApprovalRequest, source: ReturnType<typeof cardSource>, mailbox: string,
  member: boolean, report: ApprovalCard["report"], mailboxChanged = false): ApprovalCard {
  const pending = ["pending", "proposed"].includes(row.status);
  const available = member && !row.executionAttemptedAt && !row.executionClaimId && matchesBinding(row);
  return {
    artistId: row.artistId, approvalId: row.id, contentHash: row.contentHash!, revision: row.revision,
    status: row.status, executionState: row.executionState, delivery: delivery(row),
    message: source.message, mailbox, mailboxChanged, threadId: source.threadId, recipientLocked: source.recipientLocked,
    canReadHistory: member, canEdit: available && source.editable && (pending || row.status === "approved"),
    canDecide: available && pending, canSend: available && pending && source.sendable && !mailboxChanged, report
  };
}
