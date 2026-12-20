import { BadRequestException, Body, Controller, Headers, HttpCode, HttpException, HttpStatus, Post, Req, Res, UseGuards } from "@nestjs/common";
import { managerAssistantSchema } from "@storyboard/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ArtistMembershipRole } from "../generated/prisma/enums";
import { ManagerAssistantRateLimiter } from "./manager-assistant-rate-limit";
import { ManagerAssistantService } from "./manager-assistant.service";

@Controller("manager/assistant")
@UseGuards(SessionAuthGuard)
export class ManagerAssistantController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly assistant: ManagerAssistantService,
    private readonly rates: ManagerAssistantRateLimiter
  ) {}

  @Post()
  @HttpCode(200)
  async reply(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const key = JSON.stringify([artistId, operator.id]);
    if (!await this.rates.allow(key)) {
      reply.header("Retry-After", String(await this.rates.retryAfterSeconds(key)));
      reply.header("Access-Control-Expose-Headers", "Retry-After");
      reply.header("Cache-Control", "no-store");
      throw new HttpException("Too Many Requests", HttpStatus.TOO_MANY_REQUESTS);
    }
    const parsed = managerAssistantSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const role = await this.roles.getRole(operator.id, artistId);
    return this.assistant.reply(artistId, operator, parsed.data, role === ArtistMembershipRole.owner);
  }
}
