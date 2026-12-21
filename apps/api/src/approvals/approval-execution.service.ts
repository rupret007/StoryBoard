import { canActOnApproval } from "@storyboard/shared";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";
import { RolePolicyService } from "../auth/role-policy.service";
import type { PrismaService } from "../prisma/prisma.service";
import { matchesBinding, sha256, frozenSource } from "./approval-content-hash";
import { approvalActionIsExecutable } from "./approval-lifecycle";
import { messages, requireReview, type Actor, type Review } from "./approval-decision.service";

export type ExecutionOptions = {
  actorOperatorId: string;
  dryRun: boolean;
  record: (tx: Prisma.TransactionClient) => Promise<void>;
};

export class ApprovalExecutionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly load: (artistId: string, id: string) => Promise<ApprovalRequest>,
    private readonly run: (snapshot: ApprovalRequest, label: string,
      options: ExecutionOptions) => Promise<ApprovalRequest | null>
  ) {}

  async execute(artistId: string, id: string, actor: Actor, input: Review & { dryRun?: boolean }) {
    requireReview(input);
    const role = await new RolePolicyService(this.prisma).getRole(actor.id, artistId);
    let row = await this.load(artistId, id);
    if (!canActOnApproval(role, row.actionType)) {
      await this.prisma.client.auditEvent.create({ data: { artistId, aggregateType: "ApprovalRequest", aggregateId: id,
        actorOperatorId: actor.id, actorLabel: actor.email, action: "approval.decided",
        metadata: { kind: "execute", outcome: "forbidden", revision: input.expectedRevision, surface: "web_approvals" } } });
      throw new ForbiddenException(messages.forbidden);
    }
    const { idempotencyKey, expectedRevision, contentHash } = input;
    const requestFingerprint = sha256(JSON.stringify([artistId, id, "execute", expectedRevision, contentHash, actor.id, !!input.dryRun]));
    const where = { artistId_idempotencyKey: { artistId, idempotencyKey } };
    const conflict = () => new ConflictException({ code: "idempotency_conflict", message: messages.idempotency_conflict });
    const prior = await this.prisma.client.approvalDecision.findUnique({ where });
    if (prior && prior.requestFingerprint !== requestFingerprint) throw conflict();
    // The first load can precede a racing commit. Replay its receipt without
    // ever using refreshed preconditions for another claim.
    if (prior) row = await this.load(artistId, id);
    const record = async (tx: Prisma.TransactionClient) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([artistId, idempotencyKey])}, 0))`;
      const other = await tx.approvalDecision.findUnique({ where });
      if (other) throw conflict();
      await tx.approvalDecision.create({ data: { artistId, approvalId: id, kind: "execute", actorOperatorId: actor.id,
        surface: "web_approvals", expectedRevision, contentHash, requestFingerprint, idempotencyKey, outcome: "applied" } });
    };
    if (row.revision !== input.expectedRevision)
      throw new ConflictException({ code: "stale_revision", message: messages.stale_revision });
    if (row.executionState === "unknown") throw new ConflictException({ code: "execution_unknown", message: messages.execution_unknown });
    if (row.contentHash !== contentHash || !matchesBinding(row))
      throw new ConflictException({ code: "content_mismatch", message: messages.content_mismatch });
    if (prior) return row;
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
    if (!frozen)
      throw new ConflictException({ code: "content_mismatch", message: messages.content_mismatch });
    if (row.executionClaimId) return null;
    const liveRole = await new RolePolicyService(this.prisma).getRole(actor.id, artistId);
    if (!canActOnApproval(liveRole, row.actionType)) {
      throw new ForbiddenException(messages.forbidden);
    }
    const result = await this.run(frozen, actor.email, { actorOperatorId: actor.id, dryRun: !!input.dryRun, record });
    if (result) return result;
    const winner = await this.prisma.client.approvalDecision.findUnique({ where });
    if (!winner) return null;
    if (winner.requestFingerprint !== requestFingerprint) throw conflict();
    const receipt = await this.load(artistId, id);
    if (receipt.revision !== expectedRevision || receipt.contentHash !== contentHash || !matchesBinding(receipt))
      throw new ConflictException(messages.stale_revision);
    if (receipt.executionState === "unknown")
      throw new ConflictException({ code: "execution_unknown", message: messages.execution_unknown });
    return receipt;
  }

  claim(tx: Prisma.TransactionClient, row: ApprovalRequest, now: Date, conditions: Prisma.ApprovalRequestWhereInput) {
    return tx.approvalRequest.updateMany({
      where: {
        ...conditions, updatedAt: row.updatedAt, actionType: row.actionType, id: row.id, artistId: row.artistId, status: "approved",
        revision: row.revision, contentHash: row.contentHash,
        approvedSnapshot: { equals: row.approvedSnapshot as Prisma.InputJsonObject },
        executionState: { in: ["none", "pending"] }, executionClaimId: null, executionAttemptedAt: null
      },
      data: { executionClaimId: randomUUID(), executionState: "attempted", executionAttemptedAt: now }
    });
  }
}
