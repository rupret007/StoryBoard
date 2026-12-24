import { Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { SocialInboxService } from "./social-inbox.service";

@Controller("manager/social-inbox")
@UseGuards(SessionAuthGuard)
export class SocialInboxController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly inbox: SocialInboxService
  ) {}

  @Get("comment-alerts")
  @Header("Cache-Control", "private, no-store")
  async alerts(
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertOwner(operator.id, artistId);
    return this.inbox.commentAlerts(artistId, operator.id);
  }

  @Get("comment-review/:draftId")
  @Header("Cache-Control", "private, no-store")
  async review(
    @Param("draftId") draftId: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertOwner(operator.id, artistId);
    return this.inbox.commentReview(artistId, operator.id, draftId);
  }

  @Post("comment-review/:draftId/revise")
  @HttpCode(200)
  async reviseComment(
    @Param("draftId") draftId: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertOwner(operator.id, artistId);
    return this.inbox.reviseComment(artistId, draftId, body, { label: operator.email, operatorId: operator.id });
  }

  @Post("comment-review/:draftId/approve")
  @HttpCode(200)
  async approveComment(
    @Param("draftId") draftId: string,
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertOwner(operator.id, artistId);
    const result = await this.inbox.approveSelected(artistId, { draftIds: [draftId] },
      { label: operator.email, operatorId: operator.id }, new Date(), { reviewed: body });
    return { artistId, draftId, createdCount: result.createdCount, sends: result.sends, externalWrites: result.externalWrites };
  }

  /** Recorded comments and DMs for the open band. Viewers may read. Nothing is sent. */
  @Get()
  async list(
    @Query("category") category: string | undefined,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.inbox.listInbox(artistId, category);
  }

  /** Records a pasted or manual inbox item, including a TikTok reminder. Nothing is sent. */
  @Post()
  @HttpCode(200)
  async record(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const actor = { label: operator.email, operatorId: operator.id };
    const recorded = await this.inbox.recordItem(artistId, body, actor);
    // Only Auto within rules acts here. Approve first and Draft only leave the item as recorded.
    const automation = await this.inbox.autoReplyIfAllowed(artistId, recorded.recordedId, actor);
    return automation.changed
      ? { ...await this.inbox.listInbox(artistId), recordedId: recorded.recordedId, possibleEdit: recorded.possibleEdit, automation }
      : { ...recorded, automation };
  }

  /** Owner-only sweep of open comments and DMs through the Controlled Automation dial. */
  @Post("auto-replies/run")
  @HttpCode(200)
  async runAutoReplies(
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertOwner(operator.id, artistId);
    return this.inbox.processAutoReplies(artistId, { label: operator.email, operatorId: operator.id });
  }

  /**
   * Approves the checked reply drafts.
   * One local approval per draft. Nothing is sent.
   */
  @Post("approve-selected")
  @HttpCode(200)
  async approveSelected(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.inbox.approveSelected(artistId, body, { label: operator.email, operatorId: operator.id });
  }

  /** Writes a local reply draft in this band's voice. Unknown facts are flagged. Nothing is sent. */
  @Post(":id/draft-reply")
  @HttpCode(200)
  async draftReply(
    @Param("id") id: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() request: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.membership.resolveArtistId(operator.id, request.storyboardSession ?? null, header);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    return this.inbox.draftReply(artistId, id, { label: operator.email, operatorId: operator.id });
  }
}
