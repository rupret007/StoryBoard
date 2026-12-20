import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { memberPayoutRecordSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { MemberPayoutsService } from "./member-payouts.service";

/** Member payout records. A member records a payout; only an owner can undo one. Nothing here moves money. */
@Controller("member-payouts")
@UseGuards(SessionAuthGuard)
export class MemberPayoutsController {
  constructor(
    private readonly payouts: MemberPayoutsService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string, @Query("settlementId") settlementId?: string) {
    if (settlementId !== undefined && (typeof settlementId !== "string" || !settlementId.trim())) throw new BadRequestException("Choose a settlement.");
    return this.payouts.list(await this.artistId(operator.id, req, artistHeader), new Date(), settlementId);
  }

  @Post(":settlementId/:bandMemberId/paid")
  @HttpCode(200)
  async record(
    @Param("settlementId") settlementId: string, @Param("bandMemberId") bandMemberId: string, @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = memberPayoutRecordSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.payouts.record(artistId, settlementId, bandMemberId, parsed.data, { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Post(":settlementId/:bandMemberId/undo")
  @HttpCode(200)
  async undo(
    @Param("settlementId") settlementId: string, @Param("bandMemberId") bandMemberId: string,
    @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.payouts.undo(artistId, settlementId, bandMemberId, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
