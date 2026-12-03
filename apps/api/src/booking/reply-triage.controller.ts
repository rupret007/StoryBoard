import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ReplyTriageService } from "./reply-triage.service";

const prepareSchema = z.object({
  subject: z.string().trim().min(1).max(300).optional(),
  body: z.string().trim().min(1).max(20_000).optional()
}).strict().refine((value) => Boolean(value.subject) === Boolean(value.body), { message: "Send both subject and body, or neither" });

@Controller("reply-triage")
@UseGuards(SessionAuthGuard)
export class ReplyTriageController {
  constructor(
    private readonly triage: ReplyTriageService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  @Get()
  async queue(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    return this.triage.queue(await this.artistId(operator.id, req, artistHeader));
  }

  /** Creates one pending Gmail-draft approval. Nothing is drafted or sent until a person approves and runs it. */
  @Post("campaign/:id/prepare-reply")
  async prepareReply(
    @Param("id") id: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = prepareSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.triage.prepareReply(artistId, id, parsed.data, operator.email, operator.id);
  }
}
