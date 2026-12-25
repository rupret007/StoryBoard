import { Controller, Get, Header, Headers, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { RolePolicyService } from "../auth/role-policy.service";
import { DashboardHomeService, dashboardMetrics } from "./dashboard-home.service";
import { OperationalIntelligenceService } from "../operational-intelligence/operational-intelligence.service";
import { PrismaService } from "../prisma/prisma.service";
import { readBandWeek } from "./band-week";

@Controller("dashboard")
@UseGuards(SessionAuthGuard)
export class DashboardController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membership: MembershipService,
    private readonly intelligence: OperationalIntelligenceService,
    private readonly roles: RolePolicyService,
    private readonly dashboard: DashboardHomeService
  ) {}

  @Get("stats")
  async stats(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      artistHeader
    );
    return dashboardMetrics(this.prisma.client, artistId, new Date(), this.intelligence.getApprovalAttention(artistId, { operatorId: operator.id })).stats;
  }

  @Get("home")
  @Header("Cache-Control", "private, no-store")
  async home(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    const role = await this.roles.getRole(operator.id, artistId);
    return this.dashboard.read(artistId, operator.id, role);
  }

  @Get("band-week")
  async bandWeek(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    return readBandWeek(this.prisma.client, artistId, operator.id);
  }

  @Get("insights")
  async insights(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      artistHeader
    );
    await this.membership.assertMembership(operator.id, artistId);
    return this.intelligence.getInsights(artistId, { operatorId: operator.id });
  }
}
