import { Controller, Get, Headers, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SetupService } from "./setup.service";

@Controller("setup-status")
@UseGuards(SessionAuthGuard)
export class SetupController {
  constructor(
    private readonly setup: SetupService,
    private readonly membership: MembershipService
  ) {}

  @Get()
  async get(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      artistHeader
    );
    return this.setup.get(artistId);
  }
}
