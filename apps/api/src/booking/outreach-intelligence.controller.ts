import { BadRequestException, Body, Controller, Get, Headers, Post, Req, UseGuards } from "@nestjs/common";
import { z } from "zod";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { OutreachIntelligenceService } from "./outreach-intelligence.service";

@Controller("booking-outreach")
@UseGuards(SessionAuthGuard)
export class OutreachIntelligenceController {
  constructor(
    private readonly intelligence: OutreachIntelligenceService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, headerArtistId?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, headerArtistId);
  }

  @Get("workspace")
  async get(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    return this.intelligence.workspace(await this.artistId(operator.id, req, artistHeader));
  }

  @Post("pitch-draft")
  async draft(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = z
      .strictObject({
        targetId: z.string().trim().min(1).max(128),
        window: z.string().trim().min(1).max(160).optional()
      })
      .safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.intelligence.pitch(artistId, parsed.data.targetId, parsed.data.window);
  }
}
