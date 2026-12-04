import { Controller, Get, Headers, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { VenueTargetsService } from "./venue-targets.service";

/** Ranked venues to approach next. Anyone in the band can read; members can make a call / web-form task. */
@Controller("venue-targets")
@UseGuards(SessionAuthGuard)
export class VenueTargetsController {
  constructor(
    private readonly targets: VenueTargetsService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    return this.targets.list(await this.artistId(operator.id, req, artistHeader));
  }

  @Post(":venueId/contact-task")
  @HttpCode(200)
  async contactTask(
    @Param("venueId") venueId: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.targets.createContactTask(artistId, venueId, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
