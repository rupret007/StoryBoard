import { BadRequestException, Body, Controller, Get, Headers, Param, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { venueRelationshipPatchSchema, venueTouchCreateSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { VenueRelationshipService } from "./venue-relationship.service";

/** A band's history with one venue. Viewers can read; members and owners can add notes and change the tier. */
@Controller("venue-relationships")
@UseGuards(SessionAuthGuard)
export class VenueRelationshipController {
  constructor(
    private readonly relationships: VenueRelationshipService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  @Get(":venueId")
  async detail(
    @Param("venueId") venueId: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    return this.relationships.detail(await this.artistId(operator.id, req, artistHeader), venueId);
  }

  @Patch(":venueId")
  async update(
    @Param("venueId") venueId: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = venueRelationshipPatchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.relationships.update(artistId, venueId, parsed.data, { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Post(":venueId/touches")
  async addTouch(
    @Param("venueId") venueId: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = venueTouchCreateSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.relationships.addTouch(artistId, venueId, parsed.data, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
