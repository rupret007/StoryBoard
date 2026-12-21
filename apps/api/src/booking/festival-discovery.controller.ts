import { BadRequestException, Body, Controller, Headers, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { FestivalDiscoveryService } from "./festival-discovery.service";

const input = z.object({
  radius:z.int().min(1).max(500), consent:z.boolean(),
  confirmedVenueId:z.string().trim().min(1).max(100).optional()
}).strict();

@Controller("festival-discovery")
@UseGuards(SessionAuthGuard)
export class FestivalDiscoveryController {
  constructor(private readonly festivals: FestivalDiscoveryService,
    private readonly membership: MembershipService, private readonly roles: RolePolicyService) {}

  @Post()
  async search(@Body() body: unknown, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id,req.storyboardSession ?? null,header);
    await this.roles.assertCanMutateWorkflow(operator.id,artistId);
    const parsed = input.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Choose a radius from 1 to 500 miles.");
    return this.festivals.search(artistId,operator,parsed.data);
  }
}
