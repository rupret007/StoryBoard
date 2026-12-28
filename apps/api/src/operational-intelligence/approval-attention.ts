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

function approvalScope(artistId: string, role?: "owner" | "member") {
  // Match workQueue's owner-only social requests on Home and its header.
  // Background scans without a signed-in operator still count the whole band.
  return role === "member" ? { artistId, NOT: { actionType: "social_post_batch" as const } } : { artistId };
}

export function pendingDecisionWhere(artistId: string, role?: "owner" | "member") {
  return {
    ...approvalScope(artistId, role),
    status: { in: [ApprovalStatus.proposed, ApprovalStatus.pending] }
  };
}

export async function readApprovalAttention(
  db: PrismaService["client"], artistId: string, role?: "owner" | "member"
): Promise<ApprovalAttention> {
  const scope = approvalScope(artistId, role);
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
      db.approvalRequest.count({ where: pendingDecisionWhere(artistId, role) }),
      db.approvalRequest.count({
        where: {
          ...scope,
          status: ApprovalStatus.approved,
          executionAttemptedAt: null,
          actionType: { in: executableActions }
        }
      }),
      db.approvalRequest.count({
        where: {
          ...scope,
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
          ...scope,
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
          ...scope,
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
          ...scope,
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
