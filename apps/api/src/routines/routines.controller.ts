import {
  BadRequestException, Body, Controller, Get, Headers, HttpException, Optional, Param, Post, Req, UseGuards
} from "@nestjs/common";
import { bandRoutineCompileSchema, bandRoutineTrialSchema } from "@storyboard/shared";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { AnalyticsService } from "../observability/analytics.service";
import { captureApiError } from "../observability/sentry";
import { RoutineCompilerService } from "./routine-compiler.service";
import { RoutineExecutorService } from "./routine-executor.service";
import { RoutineRateLimiter } from "./routine-rate-limit";

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BadRequestException("Check the routine sentence and try again.");
  return parsed.data;
}

@Controller("routines")
@UseGuards(SessionAuthGuard)
export class RoutinesController {
  constructor(
    private readonly compiler: RoutineCompilerService,
    private readonly executor: RoutineExecutorService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    @Optional() private readonly rates?: RoutineRateLimiter,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  private artistId(operatorId: string, req: FastifyRequest, artistHeader?: string) {
    return this.membership.resolveArtistId(operatorId, req.storyboardSession ?? null, artistHeader);
  }

  private track(operator: RequestOperator, artistId: string, name: "routine_compile_started" | "routine_compile_outcome" | "routine_trial_started" | "routine_trial_outcome", props: Record<string, unknown>) {
    try {
      this.analytics?.captureFor(operator, artistId, name, props as never);
    } catch {
      // Telemetry must never change the compile or trial result.
    }
  }

  private async limit(artistId: string, operatorId: string) {
    if (this.rates && !await this.rates.allow(`${artistId}:${operatorId}`)) {
      throw new HttpException("Try again in a minute.", 429);
    }
  }

  @Get()
  async list(@CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.compiler.list(artistId);
  }

  @Post("compile")
  async compile(@Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    await this.limit(artistId, operator.id);
    this.track(operator, artistId, "routine_compile_started", {});
    try {
      const result = await this.compiler.compile(artistId, operator.id, parse(bandRoutineCompileSchema, body));
      this.track(operator, artistId, "routine_compile_outcome", {
        outcome: result.status === "preview" ? "preview" : result.status === "needs_clarification" ? "clarification" : "rejected"
      });
      return result;
    } catch (error) {
      this.track(operator, artistId, "routine_compile_outcome", { outcome: "failed" });
      const status = typeof error === "object" && error && "getStatus" in error && typeof error.getStatus === "function" ? error.getStatus() : 500;
      if (status >= 500) {
        captureApiError(error, { kind: "request", artistId, method: "POST", route: "routines/compile" });
      }
      throw error;
    }
  }

  @Get(":id")
  async get(@Param("id") id: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanRead(operator.id, artistId);
    return this.compiler.get(artistId, id);
  }

  @Post(":id/trial")
  async trial(@Param("id") id: string, @Body() body: unknown, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    await this.limit(artistId, operator.id);
    this.track(operator, artistId, "routine_trial_started", {});
    try {
      const result = await this.executor.trial(artistId, operator.id, id, parse(bandRoutineTrialSchema, body));
      this.track(operator, artistId, "routine_trial_outcome", { outcome: "completed", qualified_count: result.qualifiedCount });
      return result;
    } catch (error) {
      const status = typeof error === "object" && error && "getStatus" in error && typeof error.getStatus === "function" ? error.getStatus() : 500;
      this.track(operator, artistId, "routine_trial_outcome", {
        outcome: status === 429 ? "quota" : status === 409 ? "stale" : "failed",
        qualified_count: 0
      });
      if (status >= 500) captureApiError(error, { kind: "request", artistId, method: "POST", route: "routines/trial" });
      throw error;
    }
  }

  @Post(":id/activate")
  async activate(@Param("id") id: string, @CurrentOperator() operator: RequestOperator, @Req() req: FastifyRequest, @Headers("x-artist-id") artistHeader?: string) {
    const artistId = await this.artistId(operator.id, req, artistHeader);
    await this.roles.assertCanMutateWorkflow(operator.id, artistId);
    await this.executor.activate(artistId, operator.id, id);
    throw new HttpException("Activation is not available. Nothing was scheduled.", 409);
  }
}
