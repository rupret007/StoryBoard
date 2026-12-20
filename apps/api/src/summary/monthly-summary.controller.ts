import { Controller, Get, Headers, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { MonthlySummaryService } from "./monthly-summary.service";

@Controller("monthly-summary")
@UseGuards(SessionAuthGuard)
export class MonthlySummaryController {
  constructor(
    private readonly summary: MonthlySummaryService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  @Get()
  async get(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("month") month?: string
  ) {
    const artistId = await this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      artistHeader
    );
    return this.summary.build(artistId, month);
  }

  @Post("anonymized-proof")
  async draftProof(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("month") month?: string
  ) {
    const artistId = await this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      artistHeader
    );
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.summary.draftProof(artistId, operator, month);
  }
}
