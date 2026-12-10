import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import { showPromotionPrepareSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ShowPromotionService } from "./show-promotion.service";

@Controller("events/:id/promotion")
@UseGuards(SessionAuthGuard)
export class ShowPromotionController {
  constructor(
    private readonly promotion: ShowPromotionService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async view(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    return this.promotion.get(artistId, id);
  }

  @Post("prepare")
  @HttpCode(200)
  async prepare(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = showPromotionPrepareSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Check your ticket link, ticket type and venue handle, then try again.");
    return this.promotion.prepare(artistId, id, parsed.data, operator);
  }
}
