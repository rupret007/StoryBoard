import { BadRequestException, Body, Controller, Get, Headers, Optional, Post, Query, Req, UseGuards } from "@nestjs/common";
import { shortNoticeCreateSchema, shortNoticeQuerySchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { ShortNoticeService } from "./short-notice.service";

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/** Short-notice pushes. Reading is open to the band; creating makes a draft campaign only. */
@Controller("short-notice")
@UseGuards(SessionAuthGuard)
export class ShortNoticeController {
  constructor(
    private readonly shortNotice: ShortNoticeService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, header?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header);
  }

  @Get()
  async preview(@Query() query: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    const view = await this.shortNotice.preview(artistId, parse(shortNoticeQuerySchema, query));
    return { window: view.window, dates: view.dates, weekdays: view.weekdays, followUpDays: view.followUpDays, venues: view.venues, markets: view.markets };
  }

  @Post()
  async create(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const result = await this.shortNotice.create(artistId, parse(shortNoticeCreateSchema, body), { actorLabel: operator.email, actorOperatorId: operator.id });
    this.analytics?.captureFor(operator, artistId, "first_booking_draft", {});
    return result;
  }
}
