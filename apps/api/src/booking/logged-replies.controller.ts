import { BadRequestException, Body, Controller, Get, Headers, Optional, Post, Req, UseGuards } from "@nestjs/common";
import { loggedReplyPreviewSchema, loggedReplySchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { LoggedRepliesService } from "./logged-replies.service";

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/** Log a reply that came outside Gmail. Members log; nothing is sent. */
@Controller("logged-replies")
@UseGuards(SessionAuthGuard)
export class LoggedRepliesController {
  constructor(private readonly replies: LoggedRepliesService, private readonly membership: MembershipService, private readonly roles: RolePolicyService, @Optional() private readonly analytics?: AnalyticsService) {}

  private artistId(operatorId: string, req: FastifyRequest, header?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header);
  }

  @Get("recipients")
  async recipients(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    return this.replies.recipients(await this.artistId(operator.id, req, header));
  }

  @Post("preview")
  async preview(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.replies.preview(artistId, parse(loggedReplyPreviewSchema, body));
  }

  @Post()
  async log(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(operator.id, req, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const input = parse(loggedReplySchema, body);
    const logged = await this.replies.log(artistId, input, { actorLabel: operator.email, actorOperatorId: operator.id });
    if (logged.reply.intent) {
      this.analytics?.captureFor(operator, artistId, "reply_classified", { category: logged.reply.intent, source: input.intent ? "person" : "rules" });
    }
    return logged;
  }
}
