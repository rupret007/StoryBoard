import { BadRequestException, Controller, Get, Headers, Query, Req, UseGuards } from "@nestjs/common";
import { weekendBoardQuerySchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { WeekendBoardService } from "./weekend-board.service";

/** This band's upcoming weekend nights. Read-only for every band role. */
@Controller("weekend-board")
@UseGuards(SessionAuthGuard)
export class WeekendBoardController {
  constructor(private readonly weekends: WeekendBoardService, private readonly membership: MembershipService) {}

  @Get()
  async board(@Query() query: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    const parsed = weekendBoardQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.weekends.board(artistId, parsed.data.weeks);
  }
}
