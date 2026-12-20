import { Controller, Get, Header, Headers, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { PlanService } from "./plan.service";

@Controller("plan")
@UseGuards(SessionAuthGuard)
export class PlanController {
  constructor(private readonly membership: MembershipService, private readonly plans: PlanService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async get(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    return this.plans.getBandPlan(artistId);
  }
}
