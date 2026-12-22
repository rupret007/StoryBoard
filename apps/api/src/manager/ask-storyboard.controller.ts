import { BadRequestException, Body, Controller, Headers, HttpCode, HttpException, HttpStatus, Post, Req, Res, UseGuards } from "@nestjs/common";
import { askStoryBoardSchema } from "@storyboard/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ManagerAssistantRateLimiter } from "./manager-assistant-rate-limit";
import { askIntent } from "./ask-storyboard-answer";
import { AskStoryBoardService } from "./ask-storyboard.service";

@Controller("manager/ask")
@UseGuards(SessionAuthGuard)
export class AskStoryBoardController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly questions: AskStoryBoardService,
    private readonly rates: ManagerAssistantRateLimiter
  ) {}

  @Post()
  @HttpCode(200)
  async ask(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = askStoryBoardSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const key = JSON.stringify([artistId, operator.id]);
    if (askIntent(parsed.data.question).kind === "booking_request" && !await this.rates.allow(key)) {
      reply.header("Retry-After", String(await this.rates.retryAfterSeconds(key)));
      reply.header("Access-Control-Expose-Headers", "Retry-After");
      reply.header("Cache-Control", "no-store");
      throw new HttpException("Too many booking requests.", HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.questions.ask(artistId, operator, parsed.data.question);
  }
}
