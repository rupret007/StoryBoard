import { BadRequestException, Body, Controller, Get, Headers, Post, Req, UseGuards } from "@nestjs/common";
import { setupImportSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SetupImportService } from "./setup-import.service";

@Controller("setup-import")
@UseGuards(SessionAuthGuard)
export class SetupImportController {
  constructor(
    private readonly setup: SetupImportService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  @Get()
  async current(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.setup.current(artistId);
  }

  @Post()
  async save(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = setupImportSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.setup.save(artistId, parsed.data, operator);
  }
}
