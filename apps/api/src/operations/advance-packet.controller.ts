import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AdvancePacketService } from "./advance-packet.service";

/** Advance packets and payment check-ins. Anyone in the band reads; members draft; owners approve. Nothing is sent. */
@Controller("advance-packets")
@UseGuards(SessionAuthGuard)
export class AdvancePacketController {
  constructor(
    private readonly packets: AdvancePacketService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  @Get(":eventId")
  async get(@Param("eventId") eventId: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    return this.packets.get(await this.artistId(operator.id, req, artistHeader), eventId);
  }

  @Post(":eventId/generate")
  @HttpCode(200)
  async generate(@Param("eventId") eventId: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.packets.generate(artistId, eventId, { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Post(":eventId/approve")
  @HttpCode(200)
  async approve(@Param("eventId") eventId: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    const expected = body && typeof body === "object" && "expectedUpdatedAt" in body ? (body as { expectedUpdatedAt: unknown }).expectedUpdatedAt : null;
    if (typeof expected !== "string" || !expected) throw new BadRequestException("Approve the draft you reviewed (expectedUpdatedAt is required).");
    return this.packets.approve(artistId, eventId, expected, { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Post(":eventId/payment-reminders")
  @HttpCode(200)
  async reminders(@Param("eventId") eventId: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.packets.paymentReminders(artistId, eventId, { actorLabel: operator.email, actorOperatorId: operator.id });
  }
}
