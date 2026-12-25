import {
  APPROVAL_EXECUTABLE_ACTION_TYPES,
  APPROVAL_EXECUTION_LEASE_MS
} from "../approvals/approval-lifecycle";
import { APPROVAL_RECONCILIATION_CONCLUSIVE_OUTCOMES } from "../approvals/approval-reconciliation";
import { ApprovalStatus } from "../generated/prisma/enums";
import type { PrismaService } from "../prisma/prisma.service";

export type ApprovalAttention = {
  pendingDecision: number;
  readyToExecute: number;
  executionInProgress: number;
  needsReconciliation: number;
  reconciled: number;
  approvedNotExecutable: number;
  attentionTotal: number;
};

/** Whose numbers these are. Without a reader the count is band-wide, as the band's own alerts use it. */
export type ApprovalReader = { role?: string | null | undefined; operatorId?: string | undefined };

/** Approvals keeps social posts for an Admin, so a Manager is never told about one they cannot open. */
export function approvalsReadableBy(role: string | null | undefined) {
  return role === "member" ? { actionType: { not: "social_post_batch" as const } } : {};
}

export async function readApprovalAttention(db: PrismaService["client"], artistId: string, role?: string | null): Promise<ApprovalAttention> {
  const readable = approvalsReadableBy(role);
  const executableActions = [...APPROVAL_EXECUTABLE_ACTION_TYPES];
  const leaseCutoff = new Date(Date.now() - APPROVAL_EXECUTION_LEASE_MS);
  const [
    pendingDecision,
    readyToExecute,
    executionInProgress,
    needsReconciliation,
    reconciled,
    approvedNotExecutable
  ] = await Promise.all([
      db.approvalRequest.count({
        where: {
          artistId,
          status: { in: [ApprovalStatus.proposed, ApprovalStatus.pending] },
          ...readable
        }
      }),
      db.approvalRequest.count({
        where: {
          artistId,
          status: ApprovalStatus.approved,
          executionAttemptedAt: null,
          actionType: { in: executableActions },
          AND: readable
        }
      }),
      db.approvalRequest.count({
        where: {
          artistId,
          ...readable,
          status: ApprovalStatus.approved,
          executionAttemptedAt: { gt: leaseCutoff },
          reconciliations: {
            none: {
              outcome: {
                in: [...APPROVAL_RECONCILIATION_CONCLUSIVE_OUTCOMES]
              }
            }
          }
        }
      }),
      db.approvalRequest.count({
        where: {
          artistId,
          ...readable,
          OR: [
            { status: ApprovalStatus.failed },
            {
              status: ApprovalStatus.approved,
              executionAttemptedAt: { not: null, lte: leaseCutoff }
            }
          ],
          reconciliations: {
            none: {
              outcome: {
                in: [...APPROVAL_RECONCILIATION_CONCLUSIVE_OUTCOMES]
              }
            }
          }
        }
      }),
      db.approvalRequest.count({
        where: {
          artistId,
          ...readable,
          OR: [
            { status: ApprovalStatus.failed },
            {
              status: ApprovalStatus.approved,
              executionAttemptedAt: { not: null }
            }
          ],
          reconciliations: {
            some: {
              outcome: {
                in: [...APPROVAL_RECONCILIATION_CONCLUSIVE_OUTCOMES]
              }
            }
          }
        }
      }),
      db.approvalRequest.count({
        where: {
          artistId,
          status: ApprovalStatus.approved,
          executionAttemptedAt: null,
          actionType: { notIn: executableActions }
        }
      })
    ]);
  return {
    pendingDecision,
    readyToExecute,
    executionInProgress,
    needsReconciliation,
    reconciled,
    approvedNotExecutable,
    attentionTotal:
      pendingDecision + readyToExecute + needsReconciliation
  };
}
