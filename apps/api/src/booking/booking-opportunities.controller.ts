import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards
} from "@nestjs/common";
import { dateTimeLocalToIso } from "@storyboard/shared";
import { z } from "zod";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { calendarDate } from "../operations/member-unavailability";
import {
  bookedOpportunitySchema,
  bookingOpportunityCreateSchema,
  bookingOpportunityPatchSchema,
  bookingOpportunityStageSchema
} from "./booking-opportunity.schema";
import { BookingOpportunitiesService } from "./booking-opportunities.service";
import { opportunityConflictBatchSize } from "./opportunity-conflicts";

const opportunityId = z.string().trim().min(1).max(128);
const conflictIds = z.string().max(opportunityConflictBatchSize * 129)
  .transform((ids) => ids.split(",")).pipe(z.array(opportunityId).min(1).max(opportunityConflictBatchSize));
const previewQuery = z.object({ date: calendarDate, excludeOpportunityId: opportunityId.optional() });

@Controller()
@UseGuards(SessionAuthGuard)
export class BookingOpportunitiesController {
  constructor(
    private readonly booking: BookingOpportunitiesService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  private async artistId(
    operatorId: string,
    req: FastifyRequest,
    headerArtistId?: string
  ) {
    return this.membership.resolveArtistId(
      operatorId,
      req.storyboardSession ?? null,
      headerArtistId
    );
  }

  @Get("booking-opportunities")
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    return this.booking.list(artistId);
  }

  @Get("booking-opportunities/:id")
  async get(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    return this.booking.get(artistId, id);
  }

  @Get("booking/opportunities/conflicts-preview")
  async previewConflicts(
    @Query() query: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const parsed = previewQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { date, excludeOpportunityId } = parsed.data;
    return this.booking.previewConflicts(artistId, { date, ...(excludeOpportunityId ? { excludeOpportunityId } : {}) });
  }

  @Get("booking/opportunities/conflicts")
  async batchConflicts(
    @Query("ids") ids: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const parsed = conflictIds.safeParse(ids);
    if (!parsed.success) throw new BadRequestException("Provide between 1 and 50 opportunity IDs");
    return this.booking.batchConflicts(artistId, [...new Set(parsed.data)]);
  }

  @Get("booking/opportunities/:id/conflicts")
  async conflicts(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    return this.booking.conflicts(artistId, id);
  }

  @Post("booking-opportunities")
  async create(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookingOpportunityCreateSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.booking.create(artistId, parsed.data, operator.email, operator.id);
  }

  @Patch("booking-opportunities/:id/stage")
  async stage(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookingOpportunityStageSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    let newlyConfirmed = false;
    const updated = await this.booking.updateStage(
      artistId,
      id,
      parsed.data,
      operator.email,
      operator.id,
      (value) => { newlyConfirmed = value; }
    );
    if (newlyConfirmed) {
      this.analytics?.captureFor(operator, artistId, "booking_confirmed", { opportunity_id: id, source: "stage" });
    }
    return updated;
  }

  @Post("booking-campaigns/:campaignId/recipients/:recipientId/confirm-show")
  async confirmPitch(
    @Param("campaignId") campaignId: string, @Param("recipientId") recipientId: string,
    @Body() body: unknown, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = z.object({
      localStart: z.string().trim().min(1), timezone: z.string().trim().min(1).max(100),
      acknowledgeConflicts: z.boolean().optional()
    }).strict().safeParse(body);
    if (!parsed.success) throw new BadRequestException("Enter the show date and time and the venue’s time zone.");
    const { localStart, timezone, acknowledgeConflicts } = parsed.data;
    const start = dateTimeLocalToIso(localStart, timezone);
    if (!start.ok) throw new BadRequestException(start.message);
    const { eventId, confirmedOpportunityId } = await this.booking.confirmPitch(artistId, campaignId, recipientId,
      { date: start.value, timezone, acknowledgeConflicts }, { actorLabel: operator.email, actorOperatorId: operator.id });
    if (confirmedOpportunityId) {
      this.analytics?.captureFor(operator, artistId, "booking_confirmed", { opportunity_id: confirmedOpportunityId, source: "booked" });
    }
    return { eventId };
  }

  @Post("booking/opportunities/:id/booked")
  async booked(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookedOpportunitySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    let newlyConfirmed = false;
    const booked = await this.booking.booked(artistId, id, parsed.data, operator.email, operator.id,
      (value) => { newlyConfirmed = value; });
    if (newlyConfirmed) this.analytics?.captureFor(operator, artistId, "booking_confirmed", { opportunity_id: id, source: "booked" });
    return booked;
  }

  @Patch("booking-opportunities/:id")
  async patch(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookingOpportunityPatchSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.booking.patch(
      artistId,
      id,
      parsed.data,
      operator.email,
      operator.id
    );
  }
}
