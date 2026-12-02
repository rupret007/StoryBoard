import { Controller, Delete, Get, Header, Headers, Param, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { calendarFeedPrivacyHeaders } from "./calendar-feed-http";
import { CalendarFeedService } from "./calendar-feed.service";

@Controller("calendar-feed")
@UseGuards(SessionAuthGuard)
export class CalendarFeedController {
  constructor(private readonly feed: CalendarFeedService, private readonly membership: MembershipService) {}

  private artist(operator: RequestOperator, request: FastifyRequest, target?: string) {
    return this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, target);
  }

  @Get()
  @Header("Cache-Control", "no-store, private")
  async status(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") target?: string) {
    return this.feed.status(operator.id, await this.artist(operator, req, target));
  }

  // Members of every role manage only their own read credential.
  @Post()
  @Header("Cache-Control", "no-store, private")
  async rotate(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") target?: string) {
    return this.feed.rotate(operator, await this.artist(operator, req, target));
  }

  @Delete()
  @Header("Cache-Control", "no-store, private")
  async revoke(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") target?: string) {
    return this.feed.revoke(operator, await this.artist(operator, req, target));
  }
}

@Controller("calendar-feed")
export class CalendarFeedPublicController {
  constructor(private readonly feed: CalendarFeedService) {}

  @Get(":token.ics")
  async read(@Param("token") token: string, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.headers(calendarFeedPrivacyHeaders);
    const calendar = await this.feed.read(token);
    reply.header("Content-Disposition", 'inline; filename="storyboard.ics"').type("text/calendar; charset=utf-8");
    return calendar;
  }
}
