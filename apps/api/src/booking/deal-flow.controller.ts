import { BadRequestException, Body, Controller, Get, Headers, Optional, Param, Post, Req, UseGuards } from "@nestjs/common";
import { dealAcceptSchema, dealCounterSchema, dealStartSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { DealFlowService } from "./deal-flow.service";

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/** Offer to deal. Nothing here sends; counters and acceptances are pending approvals. */
@Controller("deal-flow")
@UseGuards(SessionAuthGuard)
export class DealFlowController {
  constructor(
    private readonly deals: DealFlowService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  private async mutable(operator: RequestOperator, req: FastifyRequest, artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return artistId;
  }

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    return this.deals.list(await this.artistId(operator.id, req, artistHeader));
  }

  @Post("start")
  async start(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.mutable(operator, req, artistHeader);
    return this.deals.start(artistId, parse(dealStartSchema, body), { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Post(":id/prepare-counter")
  async counter(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.mutable(operator, req, artistHeader);
    return this.deals.prepareCounter(artistId, id, parse(dealCounterSchema, body), { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Post(":id/accept")
  async accept(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.mutable(operator, req, artistHeader);
    let newlyConfirmed = false;
    const accepted = await this.deals.accept(artistId, id, parse(dealAcceptSchema, body), { actorLabel: operator.email, actorOperatorId: operator.id },
      undefined, (value) => { newlyConfirmed = value; });
    if (newlyConfirmed) this.analytics?.captureFor(operator, artistId, "booking_confirmed", { opportunity_id: accepted.opportunity?.id, source: "deal" });
    return accepted;
  }

  @Post(":id/pass")
  async pass(@Param("id") id: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.mutable(operator, req, artistHeader);
    return this.deals.pass(artistId, id, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
