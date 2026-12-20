import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";
import { RolePolicyService } from "../auth/role-policy.service";
import type { PrismaService } from "../prisma/prisma.service";
import { approvalContentHash, frozenSource } from "./approval-content-hash";
import { approvalActionIsExecutable } from "./approval-lifecycle";
import { messages, requireReview, type Actor, type Review } from "./approval-decision.service";

export class ApprovalExecutionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly load: (artistId: string, id: string) => Promise<ApprovalRequest>,
    private readonly run: (snapshot: ApprovalRequest, label: string,
      options: { actorOperatorId: string; dryRun: boolean }) => Promise<ApprovalRequest | null>
  ) {}

  async execute(artistId: string, id: string, actor: Actor, input: Review & { dryRun?: boolean }) {
    requireReview(input);
    const role = await new RolePolicyService(this.prisma).getRole(actor.id, artistId);
    const row = await this.load(artistId, id);
    if (role === "viewer" || (row.actionType === "social_post_batch" && role !== "owner"))
      throw new ForbiddenException(messages.forbidden);
    if (row.revision !== input.expectedRevision)
      throw new ConflictException({ code: "stale_revision", message: messages.stale_revision });
    if (row.executionState === "unknown") throw new ConflictException({ code: "execution_unknown", message: messages.execution_unknown });
    if (row.status === "executed") {
      throw new BadRequestException("Approval already executed");
    }
    if (row.status === "failed") {
      throw new BadRequestException(
        "Approval previously failed; create a new approval"
      );
    }
    if (row.status !== "approved") {
      throw new BadRequestException("Only approved requests can be executed");
    }
    if (!approvalActionIsExecutable(row.actionType)) {
      throw new BadRequestException(
        `Execution not enabled for action type: ${row.actionType}`
      );
    }
    const frozen = frozenSource(row);
    if (!frozen || input.contentHash !== approvalContentHash(frozen))
      throw new ConflictException({ code: "content_mismatch", message: messages.content_mismatch });
    if (row.executionClaimId) return null;
    return this.run(frozen, actor.email, { actorOperatorId: actor.id, dryRun: !!input.dryRun });
  }

  claim(tx: Prisma.TransactionClient, row: ApprovalRequest, now: Date, conditions: Prisma.ApprovalRequestWhereInput) {
    return tx.approvalRequest.updateMany({
      where: {
        ...conditions, id: row.id, artistId: row.artistId, status: "approved",
        revision: row.revision, contentHash: row.contentHash,
        approvedSnapshot: { equals: row.approvedSnapshot as Prisma.InputJsonObject },
        executionState: { in: ["none", "pending"] }, executionClaimId: null, executionAttemptedAt: null
      },
      data: { executionClaimId: randomUUID(), executionState: "attempted", executionAttemptedAt: now }
    });
  }
}
