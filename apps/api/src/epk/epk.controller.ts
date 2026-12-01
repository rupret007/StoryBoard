import { Controller, Get, Header, Headers, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { EpkService } from "./epk.service";

@Controller("epk")
@UseGuards(SessionAuthGuard)
export class EpkController {
  constructor(
    private readonly epk: EpkService,
    private readonly membership: MembershipService
  ) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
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
    return this.epk.get(artistId);
  }
}
