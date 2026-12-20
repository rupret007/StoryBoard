import { Body, Controller, Get, Headers, Param, Post, Put, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { assertNotDevLogin } from "../auth/dev-login-guard";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SocialBandService } from "./social-band.service";

@Controller("social")
@UseGuards(SessionAuthGuard)
export class SocialBandController {
  constructor(
    private readonly band: SocialBandService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private async artistId(operator: RequestOperator, req: FastifyRequest, headerArtistId?: string) {
    return this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, headerArtistId);
  }

  private actor(operator: RequestOperator) {
    return { label: operator.email, operatorId: operator.id };
  }

  @Post("demo-accounts")
  async demoAccounts(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.setupDemoAccounts(artistId, this.actor(operator));
  }

  @Put("voice")
  async saveVoice(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.saveVoice(artistId, body, this.actor(operator));
  }

  @Put("adapter-mode")
  async adapterMode(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.setAdapterMode(artistId, body, this.actor(operator));
  }

  @Put("metricool")
  async metricool(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.saveMetricool(artistId, body, this.actor(operator));
  }

  @Post("posts/:id/metricool-handoff")
  async handoff(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.handoff(artistId, id, body, this.actor(operator));
  }

  @Post("posts/:id/metricool-sync")
  async sync(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.sync(artistId, id, body, this.actor(operator));
  }

  @Get("meta/pages/:selectionId")
  async pages(
    @Param("selectionId") selectionId: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.listPages(artistId, selectionId, operator.id);
  }

  @Post("meta/pages/:selectionId")
  async bindPage(
    @Param("selectionId") selectionId: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.bindPage(artistId, selectionId, body, this.actor(operator));
  }

  @Post("connections/check")
  async check(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    assertNotDevLogin(operator);
    const artistId = await this.artistId(operator, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.band.checkConnections(artistId, this.actor(operator));
  }
}
