import { Controller, Get, Headers, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { MarketPitchDeskService } from "./market-pitch-desk.service";

@Controller("manager/market-pitch-desk")
@UseGuards(SessionAuthGuard)
export class MarketPitchDeskController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly desk: MarketPitchDeskService
  ) {}

  /** Recorded rooms for the open band's market. Nothing is sent and no model is called. */
  @Get()
  async read(
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.desk.read(artistId, operator.id);
  }
}
