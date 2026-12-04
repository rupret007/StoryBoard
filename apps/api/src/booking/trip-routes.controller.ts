import { Controller, Get, Headers, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { TripRoutesService } from "./trip-routes.service";

/** Open nights and nearby venues around this band's confirmed or held dates. Read-only for every band role. */
@Controller("trip-routes")
@UseGuards(SessionAuthGuard)
export class TripRoutesController {
  constructor(private readonly trips: TripRoutesService, private readonly membership: MembershipService) {}

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    return this.trips.list(artistId);
  }
}
