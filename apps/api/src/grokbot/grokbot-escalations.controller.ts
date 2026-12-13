import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import { GROKBOT_MAX_TARGET_DATES, grokBotResultEntrySchema, grokBotReviewResultSchema, isGrokBotReviewResult } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ArtistMembershipRole } from "../generated/prisma/enums";
import { GROKBOT_KINDS } from "./grokbot-payload";
import { GrokBotEscalationsService } from "./grokbot-escalations.service";

const resultSchema = z.union([grokBotReviewResultSchema, grokBotResultEntrySchema]);

const createSchema = z.object({
  kind: z.enum(GROKBOT_KINDS),
  summary: z.string().trim().min(1).max(2000),
  venueId: z.string().min(1).max(64).optional(),
  opportunityId: z.string().min(1).max(64).optional(),
  replyId: z.string().min(1).max(64).optional(),
  suggestedByApp: z.boolean().optional(),
  /** Days the band wants (YYYY-MM-DD) for a call, chase or negotiation. */
  targetDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).min(1).max(GROKBOT_MAX_TARGET_DATES).optional(),
  ask: z.string().trim().min(1).max(300).optional(),
  fallback: z.string().trim().min(1).max(300).optional()
}).strict();

@Controller("grokbot/escalations")
@UseGuards(SessionAuthGuard)
export class GrokBotEscalationsController {
  constructor(private readonly escalations: GrokBotEscalationsService, private readonly membership: MembershipService, private readonly roles: RolePolicyService) {}
  private artistId(operatorId: string, req: FastifyRequest, header?: string) { return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header); }

  @Get()
  async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    const role = await this.roles.getRole(op.id, artistId);
    return {
      configured: this.escalations.webhookConfigured(),
      canRequest: role !== ArtistMembershipRole.viewer,
      canApprove: role === ArtistMembershipRole.owner,
      escalations: await this.escalations.list(artistId)
    };
  }

  /** Where asking Grok Bot would help. Read-only. */
  @Get("suggestions")
  async suggestions(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    return this.escalations.suggestions(await this.artistId(op.id, req, h));
  }

  /** Owner only. Approving is what lets anything reach Grok Bot. */
  @Post(":id/approve")
  @HttpCode(200)
  async approve(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertOwner(op.id, artistId);
    return this.escalations.approve(artistId, id, op);
  }

  /** Owner only. Re-sends an approved handoff that failed or was not configured. */
  @Post(":id/retry")
  @HttpCode(200)
  async retry(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertOwner(op.id, artistId);
    return this.escalations.retry(artistId, id, op);
  }

  @Post(":id/cancel")
  @HttpCode(200)
  async cancel(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertCanMutateWorkflow(op.id, artistId);
    return this.escalations.cancel(artistId, id, op);
  }

  /** Record what Grok Bot found. A record only; nothing is sent. */
  @Post(":id/result")
  @HttpCode(200)
  async result(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertCanMutateWorkflow(op.id, artistId);
    const parsed = resultSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    if (isGrokBotReviewResult(parsed.data)) return this.escalations.recordReviewResult(artistId, id, parsed.data, op);
    return this.escalations.recordResult(artistId, id, parsed.data, op);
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
