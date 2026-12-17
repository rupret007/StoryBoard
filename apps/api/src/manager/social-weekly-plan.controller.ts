import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SocialWeeklyPlanService } from "./social-weekly-plan.service";

@Controller("manager/social-weekly-plans")
@UseGuards(SessionAuthGuard)
export class SocialWeeklyPlanController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly plans: SocialWeeklyPlanService
  ) {}

  /** Writes a local draft from confirmed shows and saved media. Does not approve or post. */
  @Post("draft")
  @HttpCode(200)
  async draft(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.plans.draftPlan(artistId, body, { label: operator.email, operatorId: operator.id });
  }

  /** Saved Monday drafts for the open band. Viewers may read. Nothing is posted. */
  @Get()
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.plans.listPlans(artistId);
  }

  /** One saved draft. A plan from another band is not found. */
  @Get(":id")
  async get(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.plans.getPlan(artistId, id);
  }
}

@Controller("manager/social-analytics-snapshots")
@UseGuards(SessionAuthGuard)
export class SocialAnalyticsSnapshotController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly plans: SocialWeeklyPlanService
  ) {}

  /** Recorded counts already stored for this band. No platform is called. */
  @Get()
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.plans.listSnapshots(artistId);
  }

  /** One recorded snapshot. A snapshot from another band is not found. */
  @Get(":id")
  async get(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.plans.getSnapshot(artistId, id);
  }
}
