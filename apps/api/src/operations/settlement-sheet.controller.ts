import { BadRequestException, Body, Controller, Get, Headers, Param, Put, Req, UseGuards } from "@nestjs/common";
import { settlementDealMemoSchema, settlementSheetSaveSchema } from "@storyboard/shared";
import { z } from "zod";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SettlementSheetService } from "./settlement-sheet.service";

const dealTermsReview = z.object({
  dealId: z.string().min(1),
  expectedUpdatedAt: z.iso.datetime({ offset: true }),
  expectedMemoVersion: z.number().int().positive().nullable(),
  terms: settlementDealMemoSchema
}).strict();

/** Show-night settlement sheets. Records numbers only; nothing here moves money. */
@Controller("settlement-sheets")
@UseGuards(SessionAuthGuard)
export class SettlementSheetController {
  constructor(
    private readonly sheets: SettlementSheetService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  @Get(":eventId")
  async get(@Param("eventId") eventId: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    return this.sheets.sheet(await this.artistId(operator.id, req, artistHeader), eventId);
  }

  @Put(":eventId/deal-terms")
  async saveDealTerms(@Param("eventId") eventId: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    const parsed = dealTermsReview.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.sheets.saveDealTerms(artistId, eventId, parsed.data, { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Put(":eventId")
  async save(@Param("eventId") eventId: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = settlementSheetSaveSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.sheets.save(artistId, eventId, parsed.data, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
