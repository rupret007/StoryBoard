import { BadRequestException, Body, Controller, Get, Header, Headers, Post, Req, UseGuards } from "@nestjs/common";
import { managerTodayPrepareSchema, todayFeedbackSchema, todayFeedbackUndoSchema, weeklyReportEmailDraftSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { ArtistMembershipRole } from "../generated/prisma/enums";
import { ManagerDigestService } from "./manager-digest.service";
import { ManagerTodayFeedbackService } from "./manager-today-feedback.service";
import { ManagerTodayService } from "./manager-today.service";

@Controller("manager/today")
@UseGuards(SessionAuthGuard)
export class ManagerTodayController {
  constructor(
    private readonly today: ManagerTodayService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly feedback: ManagerTodayFeedbackService,
    private readonly digests: ManagerDigestService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  /** Read-only for every member. `canPrepare` tells the UI whether to show one-click prepare. */
  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const role = await this.roles.getRole(operator.id, artistId);
    const result = await this.today.today(artistId, new Date(), operator.id);
    return { ...result, artistId, canPrepare: role !== ArtistMembershipRole.viewer };
  }

  /**
   * What's working: how far this band's past pitches got, with counts and 95%
   * ranges. Read-only for every member; it never prepares, drafts or sends.
   */
  @Get("whats-working")
  @Header("Cache-Control", "private, no-store")
  async whatsWorking(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    return this.today.whatsWorking(artistId);
  }

  /** Creates pending approvals only. Nothing is drafted or sent until a person approves and runs them. */
  @Post("prepare")
  async prepare(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = managerTodayPrepareSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.today.prepare(artistId, parsed.data, operator.email, operator.id);
  }

  /** Done / snooze / never-suggest on one item. Changes Today only; the work itself is untouched and nothing is sent. */
  @Post("feedback")
  async recordFeedback(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = todayFeedbackSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const result = await this.feedback.record(artistId, parsed.data, { actorLabel: operator.email, actorOperatorId: operator.id });
    return { ...result, artistId, canPrepare: true };
  }

  /** Bring a hidden item back. */
  @Post("feedback/undo")
  async undoFeedback(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    const parsed = todayFeedbackUndoSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const result = await this.feedback.undo(artistId, parsed.data.key, { actorLabel: operator.email, actorOperatorId: operator.id });
    return { ...result, artistId, canPrepare: true };
  }

  /** The daily digest plus this band's weekly report. Read-only; never emailed from here. */
  @Get("digest")
  @Header("Cache-Control", "private, no-store")
  async digest(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    const role = await this.roles.getRole(operator.id, artistId);
    return this.digests.digest(artistId, new Date(), { operatorId: operator.id, role });
  }

  /**
   * Owner only: put the weekly report in Approvals as a Gmail-draft request
   * addressed to the owner. Never sends.
   */
  @Post("digest/email-draft")
  async emailDraft(
    @Body() body: unknown,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertOwner(operator.id, artistId);
    const parsed = weeklyReportEmailDraftSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.digests.prepareEmailDraft(artistId, { operatorId: operator.id, email: operator.email }, parsed.data.scope ?? "band");
  }
}
