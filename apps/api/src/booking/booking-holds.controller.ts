import { BadRequestException, Body, Controller, Get, Headers, Optional, Param, Post, Req, UseGuards } from "@nestjs/common";
import { holdPlaceSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { BookingHoldsService } from "./booking-holds.service";

/** Tentative holds. Nothing here sends or writes to a calendar. */
@Controller()
@UseGuards(SessionAuthGuard)
export class BookingHoldsController {
  constructor(
    private readonly holds: BookingHoldsService,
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

  @Get("booking/holds")
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    return this.holds.list(await this.artistId(operator.id, req, artistHeader));
  }

  @Post("booking/opportunities/:id/hold")
  async place(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.mutable(operator, req, artistHeader);
    const parsed = holdPlaceSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    let newlyHeld = false;
    const held = await this.holds.place(artistId, id, parsed.data, { actorLabel: operator.email, actorOperatorId: operator.id },
      undefined, (value) => { newlyHeld = value; });
    if (newlyHeld) this.analytics?.captureFor(operator, artistId, "hold_confirmed", { opportunity_id: id, source: "manual" });
    return held;
  }

  @Post("booking/opportunities/:id/release-hold")
  async release(@Param("id") id: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.mutable(operator, req, artistHeader);
    return this.holds.release(artistId, id, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
