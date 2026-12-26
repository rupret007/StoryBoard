import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards
} from "@nestjs/common";
import {
  bookingCampaignCreateSchema,
  bookingCampaignPatchSchema,
  bookingCampaignPrepareApprovalSchema,
  bookingCampaignRecipientCreateSchema,
  bookingCampaignRecipientPatchSchema,
  bookingFollowUpCadencePatchSchema
} from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { z } from "zod";
import { BookingCampaignsService } from "./booking-campaigns.service";
import { BookingOpportunitiesService } from "./booking-opportunities.service";
import { BookingFollowUpsService } from "./booking-follow-ups.service";

const followUpPrepareSchema = z.object({
  campaignId: z.string().min(1).optional(),
  recipientIds: z.array(z.string().min(1)).min(1).max(100).optional(),
  draftOnly: z.literal(true).optional()
}).strict();

@Controller("booking-campaigns")
@UseGuards(SessionAuthGuard)
export class BookingCampaignsController {
  constructor(
    private readonly campaigns: BookingCampaignsService,
    private readonly followUps: BookingFollowUpsService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly opportunities: BookingOpportunitiesService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, headerArtistId?: string) {
    return this.membership.resolveArtistId(
      operatorId,
      req.storyboardSession ?? null,
      headerArtistId
    );
  }

  @Get()
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    return this.campaigns.list(await this.artistId(operator.id, req, artistHeader));
  }

  /** Pitched venues and whether their day-7 or day-14 follow-up is due. Read-only. */
  @Get("follow-ups")
  async followUpList(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    return this.followUps.list(await this.artistId(operator.id, req, artistHeader), new Date(), operator.id);
  }

  @Get("follow-ups/today")
  async today(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string,
    @Query("includeDateChecks") includeDateChecks?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const rows = await this.followUps.list(artistId, new Date(), operator.id, true);
    return rows.filter((row) => row.preview || (includeDateChecks === "true" && row.dateCheck));
  }

  /** Band follow-up spacing. Defaults to 7 then 14 days. Read-only for every member. */
  @Get("follow-ups/cadence")
  async followUpCadence(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    return this.followUps.cadence(await this.artistId(operator.id, req, artistHeader));
  }

  /** Owner-only. Still at most two follow-ups; nothing is sent. */
  @Patch("follow-ups/cadence")
  async updateFollowUpCadence(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    const parsed = bookingFollowUpCadencePatchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.followUps.updateCadence(artistId, parsed.data, {
      actorLabel: operator.email,
      actorOperatorId: operator.id
    });
  }

  /** Prepares follow-up approvals. Nothing is sent or drafted until a person approves and executes. */
  @Post("follow-ups/prepare")
  async prepareFollowUps(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = followUpPrepareSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.followUps.prepare(artistId, parsed.data, operator.email, operator.id);
  }

  @Get(":id")
  async get(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    return this.campaigns.get(await this.artistId(operator.id, req, artistHeader), id);
  }

  @Post()
  async create(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookingCampaignCreateSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    if (parsed.data.deliveryMode === "send_on_execution") {
      await this.roles.assertOwner(operator.id, artistId);
    }
    return this.campaigns.create(artistId, parsed.data, operator.email, operator.id);
  }

  @Patch(":id")
  async patch(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookingCampaignPatchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    if (parsed.data.deliveryMode === "send_on_execution") {
      await this.roles.assertOwner(operator.id, artistId);
    }
    return this.campaigns.patch(artistId, id, parsed.data, operator.email, operator.id);
  }

  @Post(":id/recipients")
  async addRecipient(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookingCampaignRecipientCreateSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.campaigns.addRecipient(
      artistId,
      id,
      parsed.data,
      operator.email,
      operator.id
    );
  }

  @Post(":id/recipients/:recipientId/manual-send")
  async recordManualSend(
    @Param("id") id: string, @Param("recipientId") recipientId: string,
    @Body() body: unknown, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    if (!z.object({ confirmed: z.literal(true) }).strict().safeParse(body).success) {
      throw new BadRequestException("Confirm that you already sent the draft");
    }
    return this.campaigns.recordManualSend(artistId, id, recipientId, operator.email, operator.id);
  }

  @Delete(":id/recipients/:recipientId/manual-send")
  async removeManualSend(
    @Param("id") id: string, @Param("recipientId") recipientId: string,
    @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.campaigns.recordManualSend(artistId, id, recipientId, operator.email, operator.id, true);
  }

  @Patch(":id/recipients/:recipientId")
  async patchRecipient(
    @Param("id") id: string,
    @Param("recipientId") recipientId: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookingCampaignRecipientPatchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    if (parsed.data.status === "booked") {
      return this.opportunities.bookPitch(artistId, id, recipientId, parsed.data.show, {
        actorLabel: operator.email, actorOperatorId: operator.id
      });
    }
    return this.campaigns.patchRecipient(
      artistId,
      id,
      recipientId,
      parsed.data,
      operator.email,
      operator.id
    );
  }

  @Post(":id/prepare-approval")
  async prepareApproval(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = bookingCampaignPrepareApprovalSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.campaigns.prepareApproval(
      artistId,
      id,
      parsed.data,
      operator.email,
      operator.id
    );
  }
}
