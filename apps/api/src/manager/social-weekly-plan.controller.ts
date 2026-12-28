import { Body, Controller, Get, Headers, Optional, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { SocialWeeklyPlanService } from "./social-weekly-plan.service";

@Controller("manager/social-weekly-plans")
@UseGuards(SessionAuthGuard)
export class SocialWeeklyPlanController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly plans: SocialWeeklyPlanService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  @Post("campaign")
  @HttpCode(200)
  async campaign(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const result = await this.plans.campaign(artistId, body, { label: operator.email, operatorId: operator.id });
    // Only a saved campaign returns a single preview. Options and previews are read-only.
    if (result.preview) {
      this.analytics?.captureFor(operator, artistId, "first_social_draft", {});
      this.analytics?.captureFor(operator, artistId, "first_campaign_plan", {});
    }
    return result;
  }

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
    const result = await this.plans.draftPlan(artistId, body, { label: operator.email, operatorId: operator.id });
    // A week with nothing in it is saved too, but it is not a plan yet.
    if (result.plans.some((plan) => plan.items.length)) {
      this.analytics?.captureFor(operator, artistId, "first_campaign_plan", {});
    }
    return result;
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

  /**
   * Approves a drafted week in one pass.
   * One local approval per item. Nothing is posted.
   */
  @Post(":id/approve")
  @HttpCode(200)
  async approve(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.plans.approvePlan(artistId, id, { label: operator.email, operatorId: operator.id });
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

@Controller("manager/prelaunch-analytics")
@UseGuards(SessionAuthGuard)
export class PrelaunchAnalyticsController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly plans: SocialWeeklyPlanService
  ) {}

  /** Verified Dec 17 pre-launch report for the open band. No platform is called. */
  @Get()
  async get(
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.plans.prelaunchReport(artistId);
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

  /** Stores a pasted baseline or weekly snapshot. No platform is called. */
  @Post()
  @HttpCode(200)
  async record(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.plans.recordSnapshot(artistId, body, { label: operator.email, operatorId: operator.id });
  }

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
