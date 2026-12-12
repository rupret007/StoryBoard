import { BadRequestException, Body, Controller, Headers, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { managerAssistantSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ArtistMembershipRole } from "../generated/prisma/enums";
import { ManagerAssistantService } from "./manager-assistant.service";

@Controller("manager/assistant")
@UseGuards(SessionAuthGuard)
export class ManagerAssistantController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly assistant: ManagerAssistantService
  ) {}

  @Post()
  @HttpCode(200)
  async reply(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = managerAssistantSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const role = await this.roles.getRole(operator.id, artistId);
    return this.assistant.reply(artistId, operator, parsed.data, role === ArtistMembershipRole.owner);
  }
}
