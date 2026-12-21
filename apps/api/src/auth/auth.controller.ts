import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Optional,
  Post,
  Query,
  Req,
  Res,
  UseGuards
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AnalyticsService } from "../observability/analytics.service";
import { AuthService, SignupNotAllowedError } from "./auth.service";
import { CurrentOperator } from "./current-operator.decorator";
import { MembershipService } from "./membership.service";
import { RolePolicyService } from "./role-policy.service";
import type { RequestOperator } from "./request-operator";
import { SessionAuthGuard } from "./session-auth.guard";
import {
  createOperatorOAuthState,
  operatorOAuthStateMatches,
  operatorInviteToken,
  operatorReturnPath
} from "./operator-oauth-state";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    @Optional() private readonly analytics?: AnalyticsService
  ) {}

  @Get("operator/google/start")
  startGoogle(@Res({ passthrough: false }) reply: FastifyReply, @Query("invite") invite?: string, @Query("next") next?: string) {
    const webUrl = this.config.getOrThrow<string>("WEB_URL");
    const state = createOperatorOAuthState();
    const validatedNext = operatorReturnPath(next, webUrl);
    this.auth.applyOperatorOAuthStateCookie(reply, state, invite, validatedNext);
    const url = this.auth.buildGoogleOperatorAuthUrl(state);
    return reply.code(302).redirect(url);
  }

  @Get("operator/google/callback")
  async googleCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") oauthError: string | undefined,
    @Req() req: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply
  ) {
    const webUrl = this.config.getOrThrow<string>("WEB_URL");
    const fail = (reason: string) =>
      reply.code(302).redirect(`${webUrl}/login?authError=${encodeURIComponent(reason)}`);
    const expectedState = this.auth.readOperatorOAuthStateFromRequest(req);
    if (!operatorOAuthStateMatches(expectedState, state)) {
      return fail("invalid_state");
    }
    const invite = this.auth.readOperatorOAuthInviteFromRequest(req);
    const next = this.auth.readOperatorOAuthNextFromRequest(req);
    const validatedNext = operatorReturnPath(next, webUrl);
    const successDestination = invite
      ? `${webUrl}/onboarding?invite=${encodeURIComponent(invite)}`
      : `${webUrl}${validatedNext ?? "/dashboard"}`;
    const loginFailure = (reason: string) => invite
      ? reply.code(302).redirect(`${successDestination}&authError=${encodeURIComponent(reason)}`)
      : fail(reason);
    this.auth.clearOperatorOAuthStateCookie(reply);
    if (oauthError) {
      return loginFailure("google_sign_in_cancelled");
    }
    if (!code?.trim()) {
      return loginFailure("missing_code");
    }
    try {
      const operator = await this.auth.completeGoogleOperatorLogin(code, reply);
      this.analytics?.captureFor(operator, null, "sign_in_succeeded", { method: "google" });
    } catch (error) {
      return loginFailure(error instanceof SignupNotAllowedError ? "not_invited" : "operator_login_failed");
    }
    return reply.code(302).redirect(successDestination);
  }

  @Get("dev/login")
  async devLogin(@Res({ passthrough: false }) reply: FastifyReply, @Query("invite") inviteToken?: string, @Query("next") next?: string) {
    const webUrl = this.config.getOrThrow<string>("WEB_URL");
    try {
      const operator = await this.auth.devBypassLogin(reply);
      this.analytics?.captureFor(operator, null, "sign_in_succeeded", { method: "dev" });
    } catch {
      return reply.code(302).redirect(
        `${webUrl}/login?authError=${encodeURIComponent("dev_login_unavailable")}`
      );
    }
    const invite = operatorInviteToken(inviteToken);
    if (invite) {
      return reply.code(302).redirect(`${webUrl}/onboarding?invite=${encodeURIComponent(invite)}`);
    }
    const validatedNext = operatorReturnPath(next, webUrl);
    return reply.code(302).redirect(`${webUrl}${validatedNext ?? "/dashboard"}`);
  }

  @Post("logout")
  @UseGuards(SessionAuthGuard)
  logout(@Res({ passthrough: true }) reply: FastifyReply) {
    this.auth.clearSessionCookie(reply);
    return { ok: true as const };
  }

  @Get("me")
  @UseGuards(SessionAuthGuard)
  async me(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Query("shell") shell?: string
  ) {
    const session = req.storyboardSession ?? null;
    const me = await this.auth.getMe(operator.id, session);
    // Only the active membership returned by getMe can supply shell data.
    const artistId = me.currentArtistId ?? me.memberships[0]?.artistId;
    const membership = me.memberships.find((row) => row.artistId === artistId);
    return {
      ...me,
      ...(operator.devBypass ? { devLogin: true } : {}),
      ...(shell === "1" && artistId ? { shell: await this.auth.shell(operator, artistId, membership?.role ?? null) } : {})
    };
  }

  @Post("session/artist")
  @UseGuards(SessionAuthGuard)
  async setArtist(
    @CurrentOperator() operator: RequestOperator,
    @Body() body: { artistId?: string },
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    const id = body?.artistId?.trim();
    if (!id) {
      throw new BadRequestException("artistId required");
    }
    await this.membership.resolveArtistId(operator.id, null, id);
    await this.roles.assertCanRead(operator.id, id);
    await this.auth.setCurrentArtist(operator.id, id, reply, { devBypass: operator.devBypass === true });
    return { ok: true as const, currentArtistId: id };
  }
}
