import { Controller, Get, Headers, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { BookingNextActionsService } from "./booking-next-actions.service";

/** This band's next step for each open booking. Read-only for every band role. Suggestions only; nothing is sent or called. */
@Controller("booking-next-actions")
@UseGuards(SessionAuthGuard)
export class BookingNextActionsController {
  constructor(private readonly actions: BookingNextActionsService, private readonly membership: MembershipService) {}

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    return this.actions.list(artistId);
  }
}
