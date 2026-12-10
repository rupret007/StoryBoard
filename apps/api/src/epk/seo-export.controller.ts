import { Controller, Get, Header, Headers, Param, Query, Req, UnprocessableEntityException, UseGuards } from "@nestjs/common";
import { musicEventDetailsSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SeoExportService } from "./seo-export.service";

@Controller("exports")
@UseGuards(SessionAuthGuard)
export class SeoExportController {
  constructor(
    private readonly seo: SeoExportService,
    private readonly membership: MembershipService
  ) {}

  @Get("music-group.jsonld")
  @Header("Content-Type", "application/ld+json; charset=utf-8")
  @Header("Cache-Control", "private, no-store")
  async group(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    return this.seo.group(artistId);
  }

  @Get("events/:id/music-event.jsonld")
  @Header("Content-Type", "application/ld+json; charset=utf-8")
  @Header("Cache-Control", "private, no-store")
  async event(
    @Param("id") id: string,
    @Query() query: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    const details = musicEventDetailsSchema.safeParse(query ?? {});
    if (!details.success) throw new UnprocessableEntityException("Check the organizer and ticket fields.");
    return this.seo.event(artistId, id, details.data);
  }
}
