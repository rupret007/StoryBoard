import { BadRequestException, Body, Controller, Get, Headers, Post, Query, Req, UseGuards } from "@nestjs/common";
import { weekendBoardQuerySchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { DateSlateService } from "./date-slate.service";

/** A venue and a night, never a score or a reason: the server re-ranks before staging. */
const holdRequestSchema = z.object({ venueId: z.string().trim().min(1).max(64), date: z.iso.date() }).strict();

/** Best dates on the weekend board. Any band role reads; a member stages a hold request for approval. */
@Controller("weekend-board/best-dates")
@UseGuards(SessionAuthGuard)
export class DateSlateController {
  constructor(private readonly slates: DateSlateService, private readonly membership: MembershipService, private readonly roles: RolePolicyService) {}

  @Get()
  async slate(@Query() query: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    const parsed = weekendBoardQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.slates.slate(artistId, parsed.data.weeks);
  }

  @Post("hold-request")
  async stage(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = holdRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Choose a venue and night from Best dates.");
    return this.slates.stage(artistId, parsed.data.venueId, parsed.data.date, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
