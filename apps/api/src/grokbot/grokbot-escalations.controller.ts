import { BadRequestException, Body, Controller, Get, Headers, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { GROKBOT_KINDS } from "./grokbot-payload";
import { GrokBotEscalationsService } from "./grokbot-escalations.service";

const createSchema = z.object({
  kind: z.enum(GROKBOT_KINDS),
  summary: z.string().trim().min(1).max(2000),
  venueId: z.string().min(1).max(64).optional(),
  opportunityId: z.string().min(1).max(64).optional(),
  replyId: z.string().min(1).max(64).optional(),
  suggestedByApp: z.boolean().optional()
}).strict();

@Controller("grokbot/escalations")
@UseGuards(SessionAuthGuard)
export class GrokBotEscalationsController {
  constructor(private readonly escalations: GrokBotEscalationsService, private readonly membership: MembershipService, private readonly roles: RolePolicyService) {}
  private artistId(operatorId: string, req: FastifyRequest, header?: string) { return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header); }

  @Get()
  async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    return { configured: this.escalations.webhookConfigured(), escalations: await this.escalations.list(artistId) };
  }

  @Post()
  async create(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertCanMutateWorkflow(op.id, artistId);
    const parsed = createSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.escalations.create(artistId, op, parsed.data);
  }
}
