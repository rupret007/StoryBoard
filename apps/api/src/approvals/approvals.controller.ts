import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Optional,
  Param,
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
import { randomUUID } from "node:crypto";
import { APPROVAL_BATCH_MAX_ITEMS } from "./approval-batch";
import { ApprovalsService } from "./approvals.service";
import { approvalReconciliationInputSchema } from "./approval-reconciliation";

const batchApproveSchema = z.object({
  approvalIds: z.array(z.string().trim().min(1).max(64)).min(1).max(APPROVAL_BATCH_MAX_ITEMS),
  batchKey: z.string().trim().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/).optional()
}).strict();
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
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = batchApproveSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const result = await this.approvals.approveBatch(
      artistId,
      parsed.data.approvalIds,
      parsed.data.batchKey ?? randomUUID(),
      operator.email,
      operator.id
    );
    return result;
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
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const approved = await this.approvals.approve(
      artistId, id, operator.email, operator.id, { send: body?.send === true }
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
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.present(operator.id, artistId, await this.approvals.reject(
      artistId,
      id,
      operator.email,
      body.reason,
      operator.id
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
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.present(operator.id, artistId, await this.approvals.executeApproved(artistId, id, operator.email, {
      dryRun: body?.dryRun === true,
      actorOperatorId: operator.id
    }));
  }
}
