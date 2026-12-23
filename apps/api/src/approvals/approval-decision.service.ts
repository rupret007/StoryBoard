import { canActOnApproval } from "@storyboard/shared";
import { cardSource } from "./approval-card.projector";
import { isDeepStrictEqual } from "node:util";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { ApprovalContentEditInput, ApprovalDecisionInput, ApprovalDecisionResult, ApprovalSurface } from "@storyboard/shared";
import { Prisma, type ApprovalRequest } from "../generated/prisma/client";
import type { PrismaService } from "../prisma/prisma.service";
import { assertSocialOwner } from "../social/social-owner";
import { RolePolicyService } from "../auth/role-policy.service";
import type { ApprovalExecutionService } from "./approval-execution.service";
import { outboundEmailBatchPayloadSchema, socialPostBatchPayloadSchema } from "@storyboard/shared";
import { matchesBinding, approvalContentHash, bindApproval, freezeApproval, sha256 } from "./approval-content-hash";

export type Review = Pick<ApprovalDecisionInput, "expectedRevision" | "contentHash" | "idempotencyKey">;
export type Actor = { id: string; email: string; telegramId?: bigint };
type Decision = ApprovalDecisionInput & { mailbox?: string; send?: boolean; batchKey?: string };
type Edit = (ApprovalContentEditInput & { to?: string; contentHash?: string; decision: "edit"; surface: ApprovalSurface })
  | (Review & { returnToReview: true; decision: "edit"; surface: "web_approvals" });
type Result = ApprovalDecisionResult & { approval?: ApprovalRequest };

const surfaceNames: Record<ApprovalSurface, string> = {
  web_chat: "Chat", web_approvals: "Approvals", web_quick: "Quick review", telegram: "Telegram",
  routine: "Routines", automation: "Automation"
};

export const messages = {
  applied: "Your decision was saved.",
  duplicate: "We already received this request. Nothing else was sent.",
  stale_revision: "This draft changed since you opened it. Review it again before continuing.",
  content_mismatch: "The message or its recipients changed. Review the draft again.",
  not_pending: "This request is no longer waiting for approval.",
  forbidden: "You don’t have permission to do that for this band.",
  execution_unknown: "We couldn’t confirm delivery. Check the account before taking any further action.",
  revision_required: "Reopen this draft and review it before continuing.",
  idempotency_conflict: "This request was already used for a different action. Refresh and try again."
};
export function requireReview(input?: Partial<Review>): asserts input is Review {
  if (!input?.contentHash || !input.expectedRevision || !input.idempotencyKey)
    throw new ConflictException({ code: "revision_required", message: messages.revision_required });
}

export function accepted(result: Result) {
  if (result.outcome === "duplicate" && !result.approval)
    throw new ConflictException({ code: "stale_revision", message: messages.stale_revision });
  if (result.outcome === "forbidden") throw new ForbiddenException(result.message);
  if (result.approval && (result.outcome === "applied" || result.storedOutcome === "applied")) return result.approval;
  throw new ConflictException({ code: result.storedOutcome ?? result.outcome, message: result.message });
}

async function editPayload(tx: Prisma.TransactionClient, row: ApprovalRequest, input: Edit) {
  if ("returnToReview" in input) {
    // Invalidate approval without accepting a replacement message from the client.
    const payload = row.payload;
    if (row.status !== "approved" || !["none", "pending"].includes(row.executionState) ||
        !payload || typeof payload !== "object" || Array.isArray(payload) || payload.bookingAgentCompliance || payload.campaign) {
      throw new ConflictException(messages.stale_revision);
    }
    const reply = row.actionType === "outbound_email_batch" &&
      (typeof payload.bookingReplyId === "string" || typeof payload.quietNudgeFor === "string") &&
      Array.isArray(payload.drafts) && payload.drafts.length === 1;
    const batch = outboundEmailBatchPayloadSchema.safeParse(payload);
    const reminder = batch.success && batch.data.followUp &&
      ["outbound_email_batch", "outbound_email_send_batch"].includes(row.actionType);
    if (!reply && !reminder) throw new ConflictException(messages.stale_revision);
    const next = { ...payload };
    delete next.dryRunPreview;
    return next as Prisma.InputJsonObject;
  }
  if (row.actionType === "social_post_batch") {
    const source = { ...(row.payload as Prisma.JsonObject) };
    delete source.dryRunPreview;
    const post = socialPostBatchPayloadSchema.parse(source);
    const enabled = post.targets.filter(target => target.enabled);
    if (enabled.length !== 1) throw new BadRequestException("Open the post editor to change multiple captions.");
    const target = enabled[0]!;
    if ((input.subject?.length ?? 0) > 100 || !socialPostBatchPayloadSchema.safeParse({
      ...post, targets: post.targets.map(t => t === target ? { ...t, caption: input.body, title: input.subject ?? t.title } : t)
    }).success) throw new BadRequestException("Check the caption and title before saving.");
    const changed = await tx.socialPostTarget.updateMany({
      where: { id: target.targetId, postId: post.postId, enabled: true, caption: target.caption,
        post: { artistId: row.artistId, approvalRequestId: row.id }, externalPostId: null, status: { in: ["draft", "pending"] } },
      data: { caption: input.body, ...(input.subject !== undefined && { title: input.subject }) }
    });
    if (!changed.count) throw new ConflictException(messages.stale_revision);
    target.caption = input.body;
    if (input.subject !== undefined) target.title = input.subject;
    delete post.reviewFingerprint;
    return post as Prisma.InputJsonObject;
  }
  const payload = structuredClone(row.payload) as Record<string, unknown>;
  // Compliance footers and multi-target reviews must stay in their dedicated editors.
  if (!payload || payload.bookingAgentCompliance || Array.isArray(payload.targets))
    throw new BadRequestException("Open the original editor to change this draft.");
  delete payload.dryRunPreview;
  const drafts = payload.drafts;
  const message = Array.isArray(drafts) ? drafts.length === 1 && drafts[0]?.message : payload;
  if (!message || typeof message.body !== "string") throw new BadRequestException("Choose a single message to edit.");
  if (input.to !== undefined && input.to !== message.to) {
    if (cardSource(row, true).recipientLocked) throw new BadRequestException("Recipient is locked to the source.");
    message.to = input.to;
  }
  message.body = input.body;
  if (input.subject !== undefined) message.subject = input.subject;
  if (!outboundEmailBatchPayloadSchema.safeParse(payload).success)
    throw new BadRequestException("Check the subject and message before saving.");
  return payload as Prisma.InputJsonObject;
}

export class ApprovalDecisionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly execution: ApprovalExecutionService,
    private readonly apply: (tx: Prisma.TransactionClient, row: ApprovalRequest, actor: Actor,
      input: Decision) => Promise<ApprovalRequest | string>,
    private readonly notify: (row: ApprovalRequest) => void
  ) {}

  // A saved edit advances the revision, so Auto cannot claim this review.
  static async saveSocialEdit(tx: Prisma.TransactionClient, row: ApprovalRequest, payload: object, actor: Actor) {
    const { artistId, id: approvalId, revision } = row;
    await assertSocialOwner(tx, artistId, actor.id);
    const current = socialPostBatchPayloadSchema.parse(payload);
    const previous = row.payload as { mediaBinding?: unknown };
    if (row.actionType !== "social_post_batch" || (row.contentHash && !matchesBinding(row)) ||
        !isDeepStrictEqual(previous.mediaBinding, current.mediaBinding)) throw new ConflictException(messages.stale_revision);
    const resultHash = approvalContentHash({ ...row, payload: current, approvedSnapshot: null });
    const changed = await tx.approvalRequest.updateMany({
      where: { id: approvalId, artistId, revision, contentHash: row.contentHash, status: "pending",
        executionAttemptedAt: null, executionClaimId: null },
      data: { payload: current, revision: { increment: 1 }, contentHash: resultHash,
        approvedSnapshot: Prisma.DbNull, approvedAt: null, approvedBy: null, executionState: "none" }
    });
    if (!changed.count) throw new ConflictException(messages.stale_revision);
    const requestFingerprint = sha256(JSON.stringify([approvalId, revision, resultHash, actor.id]));
    await tx.approvalDecision.create({ data: {
      artistId, approvalId, kind: "edit", surface: "web_approvals", actorOperatorId: actor.id,
      contentHash: row.contentHash ?? approvalContentHash(row), expectedRevision: revision,
      requestFingerprint, idempotencyKey: "social-edit:" + requestFingerprint,
      resultRevision: revision + 1, resultHash, outcome: "applied"
    } });
    await tx.auditEvent.create({ data: {
      artistId, aggregateId: approvalId, aggregateType: "ApprovalRequest", actorLabel: actor.email,
      actorOperatorId: actor.id, action: "approval.decided",
      metadata: { surface: "web_approvals", kind: "edit", revision, outcome: "applied", executionState: "none" }
    } });
  }

  // Social review already holds a transaction for the owner check, target
  // edits and automation cap. Commit the reviewed version in that transaction.
  static async approveSocial(tx: Prisma.TransactionClient, row: ApprovalRequest, payload: object,
    actor: Actor, surface: "automation" | "web_approvals", approvedAt: Date) {
    const { artistId, id: approvalId } = row;
    await assertSocialOwner(tx, artistId, actor.id);
    if (row.actionType !== "social_post_batch") throw new BadRequestException("Review the original post first.");
    if (row.contentHash && !matchesBinding(row)) throw new ConflictException(messages.stale_revision);
    if (surface === "automation" && row.revision > 1) return null;
    const previousMedia = (row.payload as { mediaBinding?: unknown })?.mediaBinding;
    const nextMedia = (payload as { mediaBinding?: unknown }).mediaBinding;
    if ((previousMedia || nextMedia) && !isDeepStrictEqual(previousMedia, nextMedia))
      throw new ConflictException("The media changed since you opened it. Review it again.");
    const source = { ...row, payload };
    const contentHash = approvalContentHash(source);
    const revision = row.revision + Number(contentHash !== approvalContentHash(row));
    const changed = await tx.approvalRequest.updateMany({
      where: { id: approvalId, artistId, revision: row.revision, contentHash: row.contentHash, executionClaimId: null,
        status: { in: ["pending", "proposed"] }, executionAttemptedAt: null },
      data: { status: "approved", approvedAt, approvedBy: actor.email, payload,
        revision, contentHash, approvedSnapshot: freezeApproval(source), executionState: "pending" }
    });
    if (!changed.count) return null;
    const kind = "approve_and_send";
    const requestFingerprint = sha256(JSON.stringify([artistId, approvalId, kind, surface, revision, contentHash, actor.id]));
    await tx.approvalDecision.create({ data: {
      artistId, approvalId, kind, surface, expectedRevision: revision, contentHash, actorOperatorId: actor.id,
      requestFingerprint, idempotencyKey: "social:" + requestFingerprint, outcome: "applied"
    } });
    return { revision, contentHash };
  }

  async listDecisions(artistId: string, approvalId: string) {
    const owned = await this.prisma.client.approvalRequest.findFirst({ where: { id: approvalId, artistId }, select: { id: true } });
    if (!owned) throw new NotFoundException("Approval not found");
    const rows = await this.prisma.client.approvalDecision.findMany({
      where: { artistId, approvalId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, kind: true, surface: true, actorOperatorId: true, actorTelegramId: true,
        expectedRevision: true, contentHash: true, outcome: true, createdAt: true }
    });
    return rows.map(row => ({ ...row, actorTelegramId: row.actorTelegramId?.toString() ?? null }));
  }

  editCard(artistId: string, id: string, actor: Actor, input: ApprovalContentEditInput & Review & { to: string }) {
    return this.commit(artistId, id, actor, { ...input, decision: "edit", surface: "web_chat" });
  }

  returnToReview(artistId: string, id: string, actor: Actor, input: Review) {
    requireReview(input);
    return this.commit(artistId, id, actor, { ...input, decision: "edit", surface: "web_approvals", returnToReview: true });
  }

  edit(artistId: string, id: string, actor: Actor, input: ApprovalContentEditInput) {
    return this.commit(artistId, id, actor, { ...input, decision: "edit", surface: "web_approvals" });
  }

  async decide(artistId: string, id: string, actor: Actor, input: Decision): Promise<Result> {
    requireReview(input);
    const result = await this.commit(artistId, id, actor, input);
    if (!result.approval || (result.outcome !== "applied" && result.storedOutcome !== "applied")) return result;
    if (result.outcome === "applied") this.notify(result.approval);
    if (input.decision !== "approve_and_send") return result;
    const row = result.approval;
    if (row.executionState === "unknown") return { ...result, outcome: "execution_unknown", message: messages.execution_unknown };
    if (row.executionState !== "pending" || row.executionAttemptedAt || row.executionClaimId) return result;
    const approval = await this.execution.execute(artistId, id, actor, {
      ...input, idempotencyKey: sha256("intent:" + input.idempotencyKey), contentHash: result.approval.contentHash!, expectedRevision: result.approval.revision
    });
    if (!approval) return { outcome: "not_pending", message: messages.not_pending };
    return approval.executionState === "unknown"
      ? { outcome: "execution_unknown", message: messages.execution_unknown, approval }
      : { ...result, approval };
  }

  private async commit(artistId: string, id: string, actor: Actor, input: Decision | Edit): Promise<Result> {
    const { decision: kind, expectedRevision, surface, idempotencyKey } = input;
    const requestFingerprint = sha256(JSON.stringify([artistId, id, kind, surface, expectedRevision,
      "returnToReview" in input ? ["returnToReview", input.contentHash] :
      input.decision === "edit" ? (input.to === undefined ? [input.subject, input.body] : [input.to, input.subject, input.body, input.contentHash]) : input.contentHash,
      actor.id, actor.telegramId?.toString(), "send" in input && !!input.send]));
    return this.prisma.client.$transaction(async (tx): Promise<Result> => {
      const [locked] = await tx.$queryRaw<ApprovalRequest[]>`SELECT * FROM "ApprovalRequest" WHERE id=${id} AND "artistId"=${artistId} FOR UPDATE`;
      if (!locked) throw new NotFoundException("Approval not found");
      const audit = (outcome: string, executionState = locked.executionState) => tx.auditEvent.create({ data: {
        artistId, aggregateId: id, aggregateType: "ApprovalRequest", actorLabel: actor.email, actorOperatorId: actor.id,
        action: "approval.decided", metadata: { surface, kind, revision: expectedRevision, outcome, executionState }
      } });
      const role = await new RolePolicyService(this.prisma).getRole(actor.id, artistId, tx);
      if (!canActOnApproval(role, locked.actionType)) {
        await audit("forbidden");
        return { outcome: "forbidden", message: messages.forbidden };
      }
      // Different approvals can concurrently use the same band-wide key.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([artistId, idempotencyKey])}, 0))`;
      const prior = await tx.approvalDecision.findUnique({ where: { artistId_idempotencyKey: { artistId, idempotencyKey } } });
      if (prior) {
        if (prior.requestFingerprint !== requestFingerprint) {
          await audit("idempotency_conflict");
          return { outcome: "idempotency_conflict", message: messages.idempotency_conflict };
        }
        if (prior.outcome === "applied" && !matchesBinding(locked)) {
          await audit("content_mismatch");
          return { outcome: "content_mismatch", message: messages.content_mismatch };
        }
        await audit("duplicate");
        // A legacy approve replay must never authorize execution of a later edit.
        return { outcome: "duplicate", storedOutcome: prior.outcome,
          ...(locked.revision === (prior.resultRevision ?? expectedRevision) &&
            locked.contentHash === (prior.resultHash ?? prior.contentHash) && matchesBinding(locked) ? { approval: locked } : {}),
          message: prior.outcome === "applied" ? messages.duplicate : messages[prior.outcome as keyof typeof messages] ?? messages.duplicate };
      }
      const row = await bindApproval(tx, locked);
      let approval = row;
      let outcome: "applied" | "not_pending" | "stale_revision" | "content_mismatch" = "applied";
      let message = messages.applied;
      const contentHash = input.contentHash ?? row.contentHash!;
      if (row.revision !== expectedRevision) outcome = "stale_revision";
      else if (!matchesBinding(row) || row.contentHash !== contentHash) outcome = "content_mismatch";
      else if (surface === "automation" && row.actionType === "social_post_batch" && row.revision > 1) {
        outcome = "not_pending";
        message = "A person must approve this edited post.";
      } else if (row.executionClaimId || row.executionAttemptedAt ||
        !(["pending", "proposed"].includes(row.status) || (kind === "edit" && row.status === "approved"))) {
        outcome = "not_pending";
        const last = await tx.approvalDecision.findFirst({ where: { artistId, approvalId: id, outcome: "applied" }, orderBy: { createdAt: "desc" } });
        message = row.approvedBy ? `Already ${row.status === "rejected" ? "rejected" : "approved"} by ${row.approvedBy} on ${last ? surfaceNames[last.surface] : "Approvals"}. Nothing else was sent.` : messages.not_pending;
      } else if (input.decision === "edit") {
        const payload = await editPayload(tx, row, input);
        const changed = await tx.approvalRequest.updateMany({
          where: { artistId, id, revision: expectedRevision, contentHash, status: row.status, executionClaimId: null, executionAttemptedAt: null },
          data: { payload, revision: { increment: 1 }, contentHash: approvalContentHash({ ...row, payload, approvedSnapshot: null }),
            status: "pending", approvedAt: null, approvedBy: null, approvedSnapshot: Prisma.DbNull, executionState: "none" }
        });
        if (!changed.count) throw new ConflictException(messages.stale_revision);
        approval = await tx.approvalRequest.findUniqueOrThrow({ where: { id, artistId } });
        message = "Draft updated. Review it again before approving.";
      } else {
        const changed = await this.apply(tx, row, actor, input);
        if (typeof changed === "string") {
          outcome = "not_pending";
          message = changed;
          approval = await tx.approvalRequest.findUniqueOrThrow({ where: { id, artistId } });
        } else approval = changed;
      }
      await tx.approvalDecision.create({ data: { artistId, approvalId: id, idempotencyKey, requestFingerprint,
        kind, expectedRevision, surface, contentHash, outcome, resultRevision: approval.revision, resultHash: approval.contentHash, actorOperatorId: actor.id, actorTelegramId: actor.telegramId ?? null,
        ...(input.decision !== "edit" && input.overrides ? { overrideCodes: input.overrides.map(o => o.code), overrideReason: input.overrides[0]?.reason ?? null } : {}) } });
      await audit(outcome, approval.executionState);
      return { outcome, approval, message: outcome === "applied" || outcome === "not_pending" ? message : messages[outcome] };
    });
  }
}
