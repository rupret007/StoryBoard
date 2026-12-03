import { BadRequestException, Body, Controller, Get, Headers, Post, Req, UseGuards } from "@nestjs/common";
import { managerTodayPrepareSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ArtistMembershipRole } from "../generated/prisma/enums";
import { ManagerTodayService } from "./manager-today.service";

@Controller("manager/today")
@UseGuards(SessionAuthGuard)
export class ManagerTodayController {
  constructor(
    private readonly today: ManagerTodayService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  /** Read-only for every member. `canPrepare` tells the UI whether to show one-click prepare. */
  @Get()
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const role = await this.roles.getRole(operator.id, artistId);
    const result = await this.today.today(artistId);
    return { ...result, artistId, canPrepare: role !== ArtistMembershipRole.viewer };
  }

  /** Creates pending approvals only. Nothing is drafted or sent until a person approves and runs them. */
  @Post("prepare")
  async prepare(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = managerTodayPrepareSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.today.prepare(artistId, parsed.data, operator.email, operator.id);
  }
}
