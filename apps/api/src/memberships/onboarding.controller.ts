import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Post,
  Res,
  UseGuards
} from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { MembershipService } from "../auth/membership.service";
import { CurrentOperator } from "../auth/current-operator.decorator";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SignupPolicyService } from "../auth/signup-policy.service";
import { AnalyticsService } from "../observability/analytics.service";
import { PrismaService } from "../prisma/prisma.service";
import { OnboardingService } from "./onboarding.service";

@Controller("onboarding")
@UseGuards(SessionAuthGuard)
export class OnboardingController {
  constructor(
    private readonly onboarding: OnboardingService,
    private readonly signupPolicy: SignupPolicyService,
    private readonly prisma: PrismaService,
    private readonly membership: MembershipService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  @Get("eligibility")
  async eligibility(@CurrentOperator() operator: RequestOperator) {
    const membershipCount = await this.prisma.client.artistMembership.count({
      where: { operatorId: operator.id }
    });
    return {
      signupMode: this.signupPolicy.mode(),
      canCreateFirstWorkspace: membershipCount === 0 && await this.signupPolicy.mayCreateFirstWorkspace(operator)
    };
  }

  @Post("additional-artist")
  async createAdditionalArtist(
    @Body() body: { name?: string; sourceArtistId?: string },
    @CurrentOperator() operator: RequestOperator,
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    if (typeof body?.name !== "string" || !body.name.trim() ||
        typeof body.sourceArtistId !== "string" || !body.sourceArtistId.trim()) {
      throw new BadRequestException("Band name and current band are required");
    }
    await this.membership.resolveArtistId(operator.id, null, body.sourceArtistId.trim());
    const created = await this.onboarding.createAdditionalArtist({
      operatorId: operator.id, actorLabel: operator.email, name: body.name.trim(),
      sourceArtistId: body.sourceArtistId.trim(), reply
    });
    this.analytics?.captureFor(operator, created.artistId, "band_created", { first: false });
    return created;
  }

  @Post("artist")
  async createArtist(
    @Body() body: { name?: string; slug?: string },
    @CurrentOperator() operator: RequestOperator,
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    const name = body?.name;
    if (!name?.trim()) {
      throw new BadRequestException("name required");
    }
    if (!(await this.signupPolicy.mayCreateFirstWorkspace(operator))) {
      throw new ForbiddenException("BandDuder is invite-only. Ask a band owner to send you an invitation link.");
    }
    const slug = body.slug?.trim();
    const created = await this.onboarding.createFirstArtist({
      operatorId: operator.id,
      actorLabel: operator.email,
      name: name.trim(),
      ...(slug ? { slug } : {}),
      reply
    });
    this.analytics?.captureFor(operator, created.artistId, "band_created", { first: true });
    return created;
  }
}
