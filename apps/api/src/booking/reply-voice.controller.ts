import { BadRequestException, Body, Controller, Get, Headers, Post, Put, Req, UseGuards } from "@nestjs/common";
import { replyVoiceCheckSchema, replyVoiceSettingsSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ReplyVoiceService } from "./reply-voice.service";

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/** Who signs answers to venue replies and how they sound. Owner-set. Nothing here sends. */
@Controller("reply-voice")
@UseGuards(SessionAuthGuard)
export class ReplyVoiceController {
  constructor(
    private readonly voice: ReplyVoiceService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  @Get()
  async get(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    return this.voice.get(await this.artistId(operator.id, req, artistHeader));
  }

  @Put()
  async save(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    return this.voice.save(artistId, parse(replyVoiceSettingsSchema, body), { actorLabel: operator.email, actorOperatorId: operator.id });
  }

  @Post("check")
  async check(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.voice.check(parse(replyVoiceCheckSchema, body).body);
  }
}
