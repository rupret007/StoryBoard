import { Controller, Get, Headers, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { OutcomeLearningService } from "./outcome-learning.service";

/** What this band's past pitches say about templates, venue types and send timing. Read-only for every band role. */
@Controller("outcome-learning")
@UseGuards(SessionAuthGuard)
export class OutcomeLearningController {
  constructor(private readonly learning: OutcomeLearningService, private readonly membership: MembershipService) {}

  @Get()
  async get(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    return this.learning.get(artistId);
  }
}
