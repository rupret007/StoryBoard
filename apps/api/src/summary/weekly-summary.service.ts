import { isTaskOverdueByUtcDay } from "@storyboard/shared";
import { weeklyRecommendations } from "./weekly-recommendations";
import { Injectable } from "@nestjs/common";
import {
  APPROVAL_LIFECYCLE_POLICY_VERSION,
  partitionApprovalLifecycle
} from "../approvals/approval-lifecycle";
import type {
  ApprovalRequest,
  BookingOpportunity,
  Task
} from "../generated/prisma/client";
import { approvalsReadableBy } from "../operational-intelligence/approval-attention";
import { BookingStage, TaskStatus } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";
import { projectAuditEventsForRead } from "../audit-events/audit-event-projection";

@Injectable()
export class WeeklySummaryService {
  constructor(private readonly prisma: PrismaService) {}

  async build(artistId: string, now = new Date(), role?: string | null) {
    const [opportunities, tasks, approvals, audit, commands] = await Promise.all([
      this.prisma.client.bookingOpportunity.findMany({ where: { artistId } }),
      this.prisma.client.task.findMany({
        where: { artistId },
        include: { opportunity: true }
      }),
      this.prisma.client.approvalRequest.findMany({
        where: { artistId, ...approvalsReadableBy(role) },
        include: {
          reconciliations: {
            select: { outcome: true, createdAt: true }
          }
        }
      }),
      this.prisma.client.auditEvent.findMany({
        where: { artistId },
        orderBy: { createdAt: "desc" },
        take: 15
      }),
      this.prisma.client.commandRun.findMany({
        where: { artistId },
        orderBy: { createdAt: "desc" },
        take: 10
      })
    ]);

    const byStage = Object.values(BookingStage).reduce(
      (acc, stage) => {
        acc[stage] = opportunities.filter(
          (o: BookingOpportunity) => o.stage === stage
        ).length;
        return acc;
      },
      {} as Record<string, number>
    );

    const overdueTasks = tasks.filter(
      (t: Task) =>
        t.status !== TaskStatus.done &&
        isTaskOverdueByUtcDay(t.dueAt, now)
    );

    const staleFollowUps = tasks.filter((t: Task) => {
      if (t.status === TaskStatus.done) {
        return false;
      }
      const d = new Date(t.updatedAt);
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 7);
      return d < cutoff;
    });

    const approvalWorkQueue = partitionApprovalLifecycle(approvals);
    const pendingApprovals: ApprovalRequest[] =
      approvalWorkQueue.pendingDecision;

    const activePipe = opportunities.filter(
      (o: BookingOpportunity) => !["closed", "confirmed"].includes(o.stage)
    ).length;
    const recommendations = weeklyRecommendations(approvalWorkQueue.counts, overdueTasks.length, activePipe);

    return {
      generatedAt: now.toISOString(),
      bookingPipelineByStage: byStage,
      activeOpportunities: activePipe,
      overdueTasks,
      staleFollowUpsOlderThan7d: staleFollowUps,
      pendingApprovals,
      approvalWorkQueue: {
        policyVersion: APPROVAL_LIFECYCLE_POLICY_VERSION,
        counts: approvalWorkQueue.counts,
        pendingDecision: approvalWorkQueue.pendingDecision,
        readyToExecute: approvalWorkQueue.readyToExecute,
        executionInProgress: approvalWorkQueue.executionInProgress,
        needsReconciliation: approvalWorkQueue.needsReconciliation,
        reconciled: approvalWorkQueue.reconciled,
        approvedNotExecutable: approvalWorkQueue.approvedNotExecutable
      },
      recentAudit: projectAuditEventsForRead(audit),
      recentCommands: commands,
      recommendations
    };
  }
}
