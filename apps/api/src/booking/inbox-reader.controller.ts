import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { assertNotDevLogin } from "../auth/dev-login-guard";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { InboxReaderService, type InboxActor } from "./inbox-reader.service";

const draftSchema = z.object({
  subject: z.string().max(400).optional(),
  body: z.string().max(8000).optional()
}).strict();

@Controller("inbox-reader")
@UseGuards(SessionAuthGuard)
export class InboxReaderController {
  constructor(
    private readonly inbox: InboxReaderService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, header?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header);
  }

  private actor(op: RequestOperator, isOwner: boolean): InboxActor {
    return { operatorId: op.id, actorLabel: op.email, isOwner, devLogin: op.devBypass === true };
  }

  /** Read-only. Real mail is shown to owners only; Dev login and the demo band see fixture mail. */
  @Get()
  async view(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(op.id, req, header);
    const role = await this.roles.getRole(op.id, artistId);
    return this.inbox.view(artistId, this.actor(op, role === "owner"));
  }

  /** Puts one draft answer in Approvals. Nothing is sent and Gmail is not changed. */
  @Post("messages/:messageId/draft-reply")
  async draftReply(
    @Param("messageId") messageId: string,
    @Body() body: unknown,
    @CurrentOperator() op: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.artistId(op.id, req, header);
    await this.roles.assertOwner(op.id, artistId);
    const parsed = draftSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.inbox.prepareDraft(artistId, messageId, this.actor(op, true), parsed.data);
  }

  /** Revokes the Google grant and deletes stored tokens and cached reads. */
  @Post("turn-off")
  async turnOff(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") header?: string) {
    const artistId = await this.artistId(op.id, req, header);
    await this.roles.assertOwner(op.id, artistId);
    assertNotDevLogin(op);
    return this.inbox.turnOff(artistId, this.actor(op, true));
  }
}
