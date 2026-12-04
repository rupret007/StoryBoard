import { BadRequestException, Body, Controller, Get, Headers, Param, Patch, Post, Put, Req, UseGuards } from "@nestjs/common";
import { bookingOrganizationCreateSchema, bookingOrganizationPatchSchema, bookingOrganizationVenuesSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { BookingOrganizationsService } from "./booking-organizations.service";

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/** Promoters and groups that book several rooms. Any band role reads; members write. */
@Controller("booking-organizations")
@UseGuards(SessionAuthGuard)
export class BookingOrganizationsController {
  constructor(private readonly orgs: BookingOrganizationsService, private readonly membership: MembershipService, private readonly roles: RolePolicyService) {}

  private artistId(operatorId: string, req: FastifyRequest, header?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header);
  }

  private async writer(operator: RequestOperator, req: FastifyRequest, header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return { artistId, actor: { actorLabel: operator.email, actorOperatorId: operator.id } };
  }

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.orgs.list(await this.artistId(operator.id, req, header));
  }

  @Post()
  async create(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const { artistId, actor } = await this.writer(operator, req, header);
    return this.orgs.create(artistId, parse(bookingOrganizationCreateSchema, body), actor);
  }

  @Patch(":id")
  async update(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const { artistId, actor } = await this.writer(operator, req, header);
    return this.orgs.update(artistId, id, parse(bookingOrganizationPatchSchema, body), actor);
  }

  @Put(":id/venues")
  async setVenues(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const { artistId, actor } = await this.writer(operator, req, header);
    return this.orgs.setVenues(artistId, id, parse(bookingOrganizationVenuesSchema, body), actor);
  }
}
