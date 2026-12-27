import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { GMAIL_NOT_CONNECTED } from "@storyboard/shared";

export const APPROVAL_BATCH_MAX_ITEMS = 25;

export type ApprovalBatchItemOutcome = "approved" | "already_approved" | "not_found" | "forbidden" | "not_pending" | "failed";

export type ApprovalBatchItemResult = {
  approvalId: string;
  outcome: ApprovalBatchItemOutcome;
  /** Present for any outcome other than approved or already_approved. Never exposes another band's data. */
  message?: string;
};

export type ApprovalBatchResult = {
  batchKey: string;
  requested: number;
  approved: number;
  alreadyApproved: number;
  failed: number;
  /** True only when every item ended approved or already approved. */
  complete: boolean;
  results: ApprovalBatchItemResult[];
};

type BatchRow = { id: string; status: string; actionType: string };

export type ApprovalBatchDeps = {
  /** Artist-scoped lookup: a row from another band must come back as null. */
  load: (approvalId: string) => Promise<BatchRow | null>;
  /** The single-item approval path, which owns its own transaction, role checks, and audit. */
  approveOne: (approvalId: string, batchKey: string) => Promise<unknown>;
  /** Record skipped and failed attempts. Successful decisions are audited by approveOne in its transaction. */
  audit: (entry: { approvalId: string; action: string; severity: "info" | "warning"; metadata: Record<string, unknown> }) => Promise<void>;
};

const ALREADY_APPROVED = new Set(["approved", "executed"]);
const APPROVABLE = new Set(["pending", "proposed"]);

/**
 * Approves each approval separately. One failure never stops the rest, and
 * running the same batch again is safe: items already approved are reported
 * and left alone. A batch never sends anything; approval stays a draft decision.
 */
export async function approveApprovalBatch(rawIds: readonly string[], batchKey: string, deps: ApprovalBatchDeps): Promise<ApprovalBatchResult> {
  const ids = [...new Set(rawIds)];
  const results: ApprovalBatchItemResult[] = [];
  const record = async (approvalId: string, outcome: ApprovalBatchItemOutcome, row: BatchRow | null, message?: string) => {
    results.push({ approvalId, outcome, ...(message ? { message } : {}) });
    if (outcome === "approved") return;
    try {
      await deps.audit({
        approvalId,
        action: `approval.batch_item_${outcome}`,
        severity: outcome === "already_approved" ? "info" : "warning",
        metadata: { batchKey, outcome, ...(row ? { actionType: row.actionType } : {}), ...(message ? { reason: message.slice(0, 200) } : {}) }
      });
    } catch {
      /* An unavailable audit store must not interrupt independent items. */
    }
  };

  for (const approvalId of ids) {
    let row: BatchRow | null = null;
    try {
      row = await deps.load(approvalId);
      if (!row) {
        await record(approvalId, "not_found", null, "Approval not found for this band.");
        continue;
      }
      if (ALREADY_APPROVED.has(row.status)) {
        await record(approvalId, "already_approved", row);
        continue;
      }
      if (!APPROVABLE.has(row.status)) {
        await record(approvalId, "not_pending", row, `Approval is ${row.status}, so it was left alone.`);
        continue;
      }
      await deps.approveOne(approvalId, batchKey);
      await record(approvalId, "approved", row);
    } catch (error) {
      if (error instanceof ForbiddenException) await record(approvalId, "forbidden", row, "You do not have permission to approve this item.");
      else if (error instanceof NotFoundException) await record(approvalId, "not_found", row, "Approval not found for this band.");
      else if ((error instanceof BadRequestException && error.message === GMAIL_NOT_CONNECTED) ||
          (error instanceof ConflictException && error.message.startsWith("This draft changed"))) {
        await record(approvalId, "failed", row, error.message);
      } else if ((error instanceof BadRequestException && error.message === "Approval is not pending") ||
          (error instanceof ConflictException && error.message.startsWith("Already approved"))) {
        // A second request may have won the conditional update after our read.
        const current = await deps.load(approvalId).catch(() => null);
        if (current && ALREADY_APPROVED.has(current.status)) await record(approvalId, "already_approved", current);
        else await record(approvalId, "not_pending", row, "Approval is no longer pending.");
      } else await record(approvalId, "failed", row, "Approval failed. Review the item in Approvals.");
    }
  }

  const approved = results.filter((item) => item.outcome === "approved").length;
  const alreadyApproved = results.filter((item) => item.outcome === "already_approved").length;
  const failed = results.length - approved - alreadyApproved;
  return { batchKey, requested: ids.length, approved, alreadyApproved, failed, complete: failed === 0, results };
}
