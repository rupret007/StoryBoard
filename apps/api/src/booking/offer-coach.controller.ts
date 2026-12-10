import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { OfferCoachService } from "./offer-coach.service";

const inputSchema = z.object({ version: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const sourceSchema = z.enum(["campaign", "deal", "agent"]);

@Controller("offer-check")
@UseGuards(SessionAuthGuard)
export class OfferCoachController {
  constructor(
    private readonly coach: OfferCoachService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    return this.coach.list(artistId);
  }

  @Post(":source/:id/prepare-draft")
  async prepare(
    @Param("source") source: string, @Param("id") id: string, @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const kind = sourceSchema.safeParse(source);
    const input = inputSchema.safeParse(body);
    if (!kind.success || !input.success) throw new BadRequestException("Open the current offer check to prepare a draft.");
    return this.coach.prepare(artistId, kind.data, id, input.data.version, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
