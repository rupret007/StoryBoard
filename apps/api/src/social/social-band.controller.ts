import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Put, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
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

  @Get("export.csv")
  async exportMonth(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query("month") month: unknown,
    @Query("artistId") tabArtistId?: unknown,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    // A browser download uses the band rendered in this tab, even after a session switch.
    if (tabArtistId !== undefined && (typeof tabArtistId !== "string" || !tabArtistId.trim() ||
      (artistHeader !== undefined && artistHeader !== tabArtistId))) {
      throw new BadRequestException("Check the selected band.");
    }
    const artistId = await this.artistId(operator, req, tabArtistId ?? artistHeader);
    await this.roles.assertCanRead(operator.id, artistId);
    if (typeof month !== "string" || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new BadRequestException("Choose a month in YYYY-MM format.");
    }
    const csv = await this.band.exportMonth(artistId, month);
    reply.headers({
      "cache-control": "private, no-store",
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="approved-posts-${month}.csv"`
    });
    return csv;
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
