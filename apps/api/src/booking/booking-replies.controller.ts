import { RedisFixedWindowRateLimiter } from "../common/fixed-window-rate-limiter";
import { reportInput } from "./reply-evidence";
import { BadRequestException, Body, Controller, Get, Headers, HttpException, Optional, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { holdPlaceSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { BookingRepliesService } from "./booking-replies.service";

const settingsSchema = z.object({ syncEnabled: z.boolean().optional(), aiAnalysisEnabled: z.boolean().optional() }).strict();
const patchSchema = z.object({ processingStatus: z.enum(["unread","reviewed","archived"]).optional(), intent: z.enum(["interested","offer","needs_info","decline","out_of_office","unknown"]).optional() }).strict();
const draftSchema = z.object({ subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(20000) }).strict();

@Controller("booking-replies")
@UseGuards(SessionAuthGuard)
export class BookingRepliesController {
  constructor(private readonly replies: BookingRepliesService, private readonly membership: MembershipService, private readonly roles: RolePolicyService, @Optional() private readonly analytics?: AnalyticsService) {}
  private artistId(operatorId: string, req: FastifyRequest, header?: string) { return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, header); }
  @Get("settings")
  async settings(
    @CurrentOperator() op: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") h?: string,
    @Query("includeSendStatus") includeSendStatus?: string
  ) {
    const artistId = await this.artistId(op.id, req, h);
    return this.replies.settings(artistId, includeSendStatus === "1");
  }
  @Patch("settings") async updateSettings(@Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertOwner(op.id, artistId); const parsed = settingsSchema.safeParse(body ?? {}); if (!parsed.success) throw new BadRequestException(parsed.error.flatten()); return this.replies.updateSettings(artistId, parsed.data, op.email, op.id); }
  @Get() async list(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.replies.list(await this.artistId(op.id, req, h)); }
  @Post("sync") async sync(@CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertCanMutateWorkflow(op.id, artistId); return this.replies.sync(artistId, op.email, op.id); }
  @Get(":id") async get(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { return this.replies.get(await this.artistId(op.id, req, h), id); }
  @Patch(":id") async patch(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertCanMutateWorkflow(op.id, artistId); const parsed = patchSchema.safeParse(body ?? {}); if (!parsed.success) throw new BadRequestException(parsed.error.flatten()); const row = await this.replies.patch(artistId, id, parsed.data, op.email, op.id); if (parsed.data.intent) this.analytics?.captureFor(op, artistId, "reply_classified", { category: parsed.data.intent, source: "person" }); return row; }
  @Post(":id/analyze") async analyze(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertCanMutateWorkflow(op.id, artistId); const row = await this.replies.analyze(artistId, id, op.email, op.id); if (row.intent) this.analytics?.captureFor(op, artistId, "reply_classified", { category: row.intent, source: row.analysisMode === "openai" ? "model" : "rules" }); return row; }
  @Post(":id/apply-terms") async applyTerms(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertCanMutateWorkflow(op.id, artistId); return this.replies.applyTerms(artistId, id, op.email, op.id); }
  private readonly reportRate = new RedisFixedWindowRateLimiter("booking-answer", { limit: 60, windowMs: 60000, maxKeys: 10000 });
  onModuleDestroy() { this.reportRate.onModuleDestroy(); }

  @Post(":id/answer-report")
  async reportAnswer(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator,
    @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) {
    const artistId = await this.artistId(op.id, req, h);
    await this.roles.assertCanMutateWorkflow(op.id, artistId);
    if (!await this.reportRate.allow(JSON.stringify([artistId, op.id]))) throw new HttpException("Try again in a minute.", 429);
    const parsed = reportInput.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Check which answer you are recording.");
    const track = (outcome?: "recorded" | "corrected" | "failed") => {
      try {
        if (outcome) this.analytics?.captureFor(op, artistId, "booking_answer_outcome", { outcome });
        else this.analytics?.captureFor(op, artistId, "booking_answer_started", {});
      } catch { /* Optional telemetry must never change the report. */ }
    };
    track();
    try {
      const saved = await this.replies.recordAnswer(artistId, id, parsed.data, op.email, op.id);
      track(parsed.data.action === "undo" ? "corrected" : "recorded");
      return saved;
    } catch (error) {
      track("failed");
      throw error;
    }
  }
  @Post(":id/prepare-approval") async prepare(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertCanMutateWorkflow(op.id, artistId); const parsed = draftSchema.safeParse(body ?? {}); if (!parsed.success) throw new BadRequestException(parsed.error.flatten()); return this.replies.prepareApproval(artistId, id, parsed.data, op.email, op.id); }
  @Post(":id/prepare-confirmation") async prepareConfirmation(@Param("id") id: string, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertCanMutateWorkflow(op.id, artistId); return this.replies.prepareConfirmation(artistId, id, op.email, op.id); }
  @Post(":id/place-hold") async placeHold(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() op: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") h?: string) { const artistId = await this.artistId(op.id, req, h); await this.roles.assertCanMutateWorkflow(op.id, artistId); const parsed = holdPlaceSchema.safeParse(body ?? {}); if (!parsed.success) throw new BadRequestException(parsed.error.flatten()); let newlyHeld = false; const held = await this.replies.placeHold(artistId, id, parsed.data, op.email, op.id, (value) => { newlyHeld = value; }); if (newlyHeld) this.analytics?.captureFor(op, artistId, "hold_confirmed", { opportunity_id: held.opportunity.id, source: "reply" }); return held; }
}
