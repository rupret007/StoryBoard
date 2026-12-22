import { HttpException } from "@nestjs/common";
import { approvalCardMutation } from "@storyboard/shared";
import { RedisFixedWindowRateLimiter } from "../common/fixed-window-rate-limiter";
import { captureApiError } from "../observability/sentry";
import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  Get,
  Headers,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import {
  ApprovalStatus,
  ArtistMembershipRole
} from "../generated/prisma/enums";
import { DATE_SLATE_HOLD_ACTION } from "../booking/date-slate-hold";
import { AnalyticsService } from "../observability/analytics.service";
import { presentApprovalResponse } from "./approval-response";
import { approvalDecisionSchema, approvalContentEditSchema } from "@storyboard/shared";
import { accepted, messages } from "./approval-decision.service";
import { APPROVAL_BATCH_MAX_ITEMS } from "./approval-batch";
import { ApprovalsService } from "./approvals.service";
import { approvalReconciliationInputSchema } from "./approval-reconciliation";

const reviewSchema = approvalDecisionSchema.pick({ expectedRevision: true, contentHash: true, idempotencyKey: true });
const batchApproveSchema = z.object({
  items: z.array(reviewSchema.omit({ idempotencyKey: true }).extend({ id: z.string().min(1).max(64) })).min(1).max(APPROVAL_BATCH_MAX_ITEMS),
  batchKey: approvalDecisionSchema.shape.idempotencyKey
}).strict();

function reviewed(req: FastifyRequest, body: unknown) {
  const data = (body ?? {}) as Record<string, unknown>;
  const headers = req.headers ?? {};
  const input = {
    expectedRevision: data.expectedRevision ?? Number(headers["x-expected-revision"] ?? headers["expected-revision"]),
    contentHash: data.contentHash ?? headers["x-content-hash"] ?? headers["content-hash"] ?? headers["if-match"]?.replaceAll('"', ''),
    idempotencyKey: headers["idempotency-key"] ?? data.idempotencyKey
  };
  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) throw new ConflictException({ code: "revision_required", message: messages.revision_required });
  return parsed.data;
}

const approvalStatusSchema = z.nativeEnum(ApprovalStatus);
const listPaginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0)
});

function parseApprovalStatus(rawStatus?: string) {
  if (rawStatus === undefined) {
    return undefined;
  }
  const parsed = approvalStatusSchema.safeParse(rawStatus);
  if (!parsed.success) {
    throw new BadRequestException("Invalid approval status");
  }
  return parsed.data;
}

function parseApprovalListPagination(limitRaw?: string, offsetRaw?: string) {
  const parsed = listPaginationSchema.safeParse({
    limit: limitRaw,
    offset: offsetRaw
  });
  if (!parsed.success) {
    throw new BadRequestException("Invalid approval list pagination");
  }
  return parsed.data;
}

@Controller("approvals")
@UseGuards(SessionAuthGuard)
export class ApprovalsController {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  private async authorize(operator: RequestOperator, artistId: string, id: string, kind: string) {
    try {
      await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    } catch (error) {
      await this.approvals.auditRefusal(artistId, id, operator, kind);
      throw error;
    }
  }

  private async artistId(
    operatorId: string,
    req: FastifyRequest,
    headerArtistId?: string
  ) {
    return this.membership.resolveArtistId(
      operatorId,
      req.storyboardSession ?? null,
      headerArtistId
    );
  }

  private async present(operatorId: string, artistId: string, response: unknown) {
    const owner = await this.roles.getRole(operatorId, artistId) === ArtistMembershipRole.owner;
    return presentApprovalResponse(response, owner);
  }

  @Get()
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("status") status?: string,
    @Query("limit") limitRaw?: string,
    @Query("offset") offsetRaw?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const pagination = parseApprovalListPagination(limitRaw, offsetRaw);
    return this.present(operator.id, artistId, await this.approvals.list(artistId, parseApprovalStatus(status), pagination));
  }

  @Get("pending")
  async pending(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("limit") limitRaw?: string,
    @Query("offset") offsetRaw?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const pagination = parseApprovalListPagination(limitRaw, offsetRaw);
    return this.present(operator.id, artistId, await this.approvals.pending(artistId, pagination));
  }

  @Get("ready-to-execute")
  async readyToExecute(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("limit") limitRaw?: string,
    @Query("offset") offsetRaw?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const pagination = parseApprovalListPagination(limitRaw, offsetRaw);
    return this.present(operator.id, artistId, await this.approvals.readyToExecute(artistId, pagination));
  }

  @Get("work-queue")
  async workQueue(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("limit") limitRaw?: string,
    @Query("offset") offsetRaw?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const role = await this.roles.getRole(operator.id, artistId);
    const pagination = parseApprovalListPagination(limitRaw, offsetRaw);
    return presentApprovalResponse(await this.approvals.workQueue(
      artistId,
      role !== ArtistMembershipRole.viewer,
      pagination,
      role === ArtistMembershipRole.owner
    ), role === ArtistMembershipRole.owner);
  }

  @Get(":id")
  async get(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    return this.present(operator.id, artistId, await this.approvals.get(artistId, id));
  }

  private readonly cardRate = new RedisFixedWindowRateLimiter("approval-card", { limit: 60, windowMs: 60000, maxKeys: 10000 });

  onModuleDestroy() { this.cardRate.onModuleDestroy(); }

  @Get(":id/card")
  async card(@Param("id") id: string, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    return this.approvals.card(artistId, id, operator.id);
  }

  @Patch(":id/card")
  async updateCard(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.authorize(operator, artistId, id, "card");
    if (!await this.cardRate.allow(JSON.stringify([artistId, operator.id]))) throw new HttpException("Try again in a minute.", 429);
    const parsed = approvalCardMutation.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Check the address, subject and message.");
    const operation = parsed.data.decision;
    const track = (outcome?: "saved" | "uncertain" | "stale" | "failed") => {
      try {
        if (outcome) this.analytics?.captureFor(operator, artistId, "approval_card_outcome", { operation, outcome });
        else this.analytics?.captureFor(operator, artistId, "approval_card_started", { operation });
      } catch { /* Optional analytics cannot change a decision. */ }
    };
    track();
    try {
      const card = await this.approvals.mutateCard(artistId, id, operator, parsed.data);
      track(card.delivery === "uncertain" ? "uncertain" : card.delivery === "failed" ? "failed" : "saved");
      return card;
    } catch (error) {
      const outcome = error instanceof ConflictException ? "stale" : "failed";
      track(outcome);
      captureApiError(new Error("Approval card " + outcome), { kind: "request", artistId, method: "PATCH", route: "approval-card/" + operation });
      if (error instanceof HttpException) throw error;
      throw new HttpException("Could not confirm the result. Refresh before continuing.", 503);
    }
  }

  @Get(":id/guardrails")
  async guardrails(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    return this.approvals.guardrailReport(artistId, id);
  }

  @Get(":id/reconciliations")
  async reconciliations(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const role = await this.roles.getRole(operator.id, artistId);
    return presentApprovalResponse(await this.approvals.reconciliations(
      artistId,
      id,
      role !== ArtistMembershipRole.viewer,
      role === ArtistMembershipRole.owner
    ), role === ArtistMembershipRole.owner);
  }

  @Post(":id/reconciliations")
  async recordReconciliation(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = approvalReconciliationInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.present(operator.id, artistId, await this.approvals.recordReconciliation(
      artistId,
      id,
      parsed.data,
      operator.email,
      operator.id
    ));
  }

  /** Approve up to 25 drafts, each on its own. Per-item results report partial failure. Never sends. */
  @Post("batch-approve")
  async batchApprove(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.authorize(operator, artistId, artistId, "batch");
    const parsed = batchApproveSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const result = await this.approvals.approveBatch(
      artistId,
      parsed.data.items,
      parsed.data.batchKey,
      operator.email,
      operator.id
    );
    return result;
  }

  @Post("quick/:id/:action")
  async quick(@Param("id") id: string, @Param("action") action: string, @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.authorize(operator, artistId, id, "quick");
    const review = reviewed(req, body);
    if (action !== "approve" && action !== "reject") throw new BadRequestException("Choose approve or reject.");
    const result = await this.approvals.decisions.decide(artistId, id, operator, {
      ...review, decision: action, surface: "web_quick", send: action === "approve" && (body as { send?: boolean })?.send === true
    });
    return this.present(operator.id, artistId, accepted(result));
  }

  @Post(":id/decide")
  async decide(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.authorize(operator, artistId, id, "decide");
    const parsed = approvalDecisionSchema.safeParse({ ...(body as object), ...reviewed(req, body), surface: "web_approvals" });
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const result = await this.approvals.decisions.decide(artistId, id, operator, parsed.data);
    return this.present(operator.id, artistId, result);
  }

  @Patch(":id/content")
  async edit(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.authorize(operator, artistId, id, "edit");
    const key = req.headers?.["idempotency-key"];
    const data = key ? { ...(body as object), idempotencyKey: key } : body;
    const reset = reviewSchema.extend({ returnToReview: z.literal(true) }).strict().safeParse(data);
    if (reset.success) {
      return this.present(operator.id, artistId, await this.approvals.decisions.returnToReview(artistId, id, operator, reset.data));
    }
    const parsed = approvalContentEditSchema.safeParse(data);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.present(operator.id, artistId, await this.approvals.decisions.edit(artistId, id, operator, parsed.data));
  }

  @Get(":id/decisions")
  async history(@Param("id") id: string, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.approvals.decisions.listDecisions(artistId, id);
  }

  @Post(":id/approve")
  async approve(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Body() body?: { send?: boolean }
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.authorize(operator, artistId, id, "approve");
    const review = reviewed(req, body);
    const approved = await this.approvals.approve(
      artistId, id, operator.email, operator.id, { ...review, send: body?.send === true }
    );
    // A campaign pitch, not a reply draft or other email.
    if ((approved.payload as { campaign?: unknown } | null)?.campaign) {
      this.analytics?.captureFor(operator, artistId, "pitch_approved", { approval_id: approved.id, send: approved.actionType === "outbound_email_send_batch" });
    } else if (approved.actionType === DATE_SLATE_HOLD_ACTION) {
      this.analytics?.captureFor(operator, artistId, "hold_confirmed", { opportunity_id: approved.opportunityId ?? undefined, source: "slate" });
    }
    return this.present(operator.id, artistId, approved);
  }

  @Post(":id/reject")
  async reject(
    @Param("id") id: string,
    @Body() body: { reason?: string },
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.authorize(operator, artistId, id, "reject");
    const review = reviewed(req, body);
    return this.present(operator.id, artistId, await this.approvals.reject(
      artistId,
      id,
      operator.email,
      body?.reason,
      operator.id, review
    ));
  }

  @Post(":id/execute")
  async execute(
    @Param("id") id: string,
    @Body() body: { dryRun?: boolean },
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.authorize(operator, artistId, id, "execute");
    const review = reviewed(req, body);
    return this.present(operator.id, artistId, await this.approvals.executeApproved(artistId, id, operator.email, {
      ...review, dryRun: body?.dryRun === true,
      actorOperatorId: operator.id
    }));
  }
}
