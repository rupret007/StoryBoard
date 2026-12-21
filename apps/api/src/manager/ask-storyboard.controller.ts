import { BadRequestException, Body, Controller, Headers, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { askStoryBoardSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AskStoryBoardService } from "./ask-storyboard.service";

@Controller("manager/ask")
@UseGuards(SessionAuthGuard)
export class AskStoryBoardController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly questions: AskStoryBoardService
  ) {}

  @Post()
  @HttpCode(200)
  async ask(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = askStoryBoardSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.questions.ask(artistId, operator, parsed.data.question, new Date(), parsed.data);
  }
}
