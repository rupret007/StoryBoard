import { BadRequestException, Body, Controller, Get, Headers, Optional, Param, Patch, Put, Query, Req, UseGuards } from "@nestjs/common";
import { SHOW_INVOICE_KINDS, memberSharesSchema, showMoneyPatchSchema } from "@storyboard/shared";
import { z } from "zod";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { ShowMoneyService } from "./show-money.service";

const rollupQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }).strict();
const invoiceQuery = z.object({ kind: z.enum(SHOW_INVOICE_KINDS).default("invoice") }).strict();

/** Show money and invoice drafts. There is no send, charge or payment-link route. */
@Controller("show-money")
@UseGuards(SessionAuthGuard)
export class ShowMoneyController {
  constructor(
    private readonly money: ShowMoneyService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  private parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return parsed.data;
  }

  @Get("rollup")
  async rollup(@Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertMinRole(op.id, artistId, "member");
    const { month } = this.parse(rollupQuery, query);
    return this.money.rollup(artistId, month ?? new Date().toISOString().slice(0, 7));
  }

  @Put("member-shares")
  async memberShares(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertOwner(op.id, artistId);
    return this.money.setMemberShares(artistId, this.parse(memberSharesSchema, body), { actorLabel: op.email, actorOperatorId: op.id });
  }

  /** Profit, payouts and expenses are for band members, as on the rollup. */
  @Get(":eventId")
  async summary(@Param("eventId") eventId: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertMinRole(op.id, artistId, "member");
    return this.money.summary(artistId, eventId);
  }

  @Patch(":eventId")
  async patch(@Param("eventId") eventId: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertCanMutateWorkflow(op.id, artistId);
    return this.money.patch(artistId, eventId, this.parse(showMoneyPatchSchema, body), { actorLabel: op.email, actorOperatorId: op.id });
  }

  /** Includes the bill-to email, so viewers cannot read it. */
  @Get(":eventId/invoice-draft")
  async invoiceDraft(@Param("eventId") eventId: string, @Query() query: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertMinRole(op.id, artistId, "member");
    const { kind } = this.parse(invoiceQuery, query);
    const draft = await this.money.invoiceDraft(artistId, eventId, kind);
    // A read, not a creation. Viewers never get here: the role check above refuses them.
    this.analytics?.captureFor(op, artistId, "invoice_draft_viewed", { show_id: eventId, kind });
    return draft;
  }
}
