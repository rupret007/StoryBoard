import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards
} from "@nestjs/common";
import { venueDoNotContactSchema, venueImportSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { expandCsvImportBody, venueCsvColumns } from "../common/csv-import";
import { venueCreateSchema, venuePatchSchema } from "./venue-patch.schema";
import {
  venueCreateOpportunitySchema,
  venueCreateProspectSchema
} from "./venue-booking.schema";
import { VenueBookingService } from "./venue-booking.service";
import { VenuesService } from "./venues.service";

@Controller("venues")
@UseGuards(SessionAuthGuard)
export class VenuesController {
  constructor(
    private readonly venues: VenuesService,
    private readonly venueBooking: VenueBookingService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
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

  @Get()
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    return this.venues.list(artistId);
  }

  @Get("research")
  async research(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    return this.venues.research(await this.artistId(operator.id, req, artistHeader));
  }

  @Get(":id/pack")
  async getPack(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const detail = await this.venueBooking.getPackDetail(artistId, id);
    const suggestedNextContactAt = await this.venues.suggestContact(artistId, detail.venue, detail.pack.bookingEmail);
    return { ...detail, suggestedNextContactAt };
  }

  @Post(":id/opportunities")
  async createOpportunity(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = venueCreateOpportunitySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.venueBooking.createOpportunityFromVenue(
      artistId,
      id,
      parsed.data,
      operator.email,
      operator.id
    );
  }

  @Post(":id/prospects")
  async createProspect(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = venueCreateProspectSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.venueBooking.createProspectFromVenue(
      artistId,
      id,
      parsed.data,
      operator.email,
      operator.id
    );
  }

  @Get(":id")
  async get(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    return this.venues.get(artistId, id);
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
    const parsed = venueCreateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.venues.create(artistId, parsed.data, operator.email, operator.id);
  }

  @Post("import")
  async importVenues(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = venueImportSchema.safeParse(expandCsvImportBody(body, venueCsvColumns));
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.venues.importRows(artistId, parsed.data, operator);
  }

  /** Marking needs member access and a reason; clearing it is owner-only. */
  @Put(":id/do-not-contact")
  async setDoNotContact(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = venueDoNotContactSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    if (!parsed.data.doNotContact) await this.roles.assertOwner(operator.id, artistId);
    return this.venues.setDoNotContact(artistId, id, parsed.data, operator.email, operator.id);
  }

  @Patch(":id")
  async update(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = venuePatchSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.venues.update(artistId, id, parsed.data, operator.email, operator.id);
  }
}
