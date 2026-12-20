import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyReply, FastifyRequest } from "fastify";
import { google } from "googleapis";
import { AuthService } from "../auth/auth.service";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import { PrismaService } from "../prisma/prisma.service";
import { StoryboardQueueService } from "../queue/storyboard-queue.service";
import { SecretBox } from "./crypto/secret-box";
import { GMAIL_SCOPE, GMAIL_READONLY_SCOPE, GOOGLE_CONNECTION_PROVIDER } from "./google-oauth.constants";
import type { GoogleStoredSecretsV1 } from "./google-stored-secrets";
import { OAuthPkceStore } from "./oauth-pkce-store";
import { verifyOAuthState } from "./oauth-state";

const STATE_TTL_MS = 15 * 60 * 1000;

@Controller("auth/google")
export class GoogleOAuthCallbackController {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBox,
    private readonly auth: AuthService,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly queue: StoryboardQueueService,
    private readonly pkce: OAuthPkceStore
  ) {}

  @Get("callback")
  async callback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") oauthError: string | undefined,
    @Req() req: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply
  ) {
    const webUrl = this.config.getOrThrow<string>("WEB_URL");
    const failRedirect = (reason: string) =>
      reply.code(302).redirect(
        `${webUrl}/?googleError=${encodeURIComponent(reason)}`
      );

    if (oauthError) {
      return failRedirect(oauthError);
    }
    if (!code?.trim() || !state?.trim()) {
      return failRedirect("missing_code_or_state");
    }
    if (!this.secretBox.configured()) {
      return failRedirect("encryption_not_configured");
    }
    const sessionSecret = this.config.getOrThrow<string>("SESSION_SECRET");
    const st = verifyOAuthState(state, sessionSecret, STATE_TTL_MS);
    if (!st) {
      return failRedirect("invalid_state");
    }
    const operator = await this.auth.operatorFromRequestCookies(req);
    if (!operator || operator.id !== st.operatorId) {
      return failRedirect("session_mismatch");
    }
    if (operator.devBypass === true) {
      return failRedirect("dev_login_blocked");
    }
    try {
      await this.membership.assertMembership(operator.id, st.artistId);
      if (st.purpose !== "personal") await this.roles.assertOwner(operator.id, st.artistId);
    } catch {
      return failRedirect("not_authorized");
    }
    const clientId = this.config.get<string | undefined>("GOOGLE_CLIENT_ID");
    const clientSecret = this.config.get<string | undefined>(
      "GOOGLE_CLIENT_SECRET"
    );
    const redirectUri = this.config.get<string | undefined>(
      "GOOGLE_REDIRECT_URI"
    );
    if (!clientId?.trim() || !clientSecret?.trim() || !redirectUri?.trim()) {
      return failRedirect("oauth_not_configured");
    }
    const oauth2 = new google.auth.OAuth2(
      clientId.trim(),
      clientSecret.trim(),
      redirectUri.trim()
    );
    if (!st.nonce) {
      return failRedirect("pkce_required");
    }
    const codeVerifier = await this.pkce.take(st.nonce);
    if (!codeVerifier) {
      return failRedirect("state_replayed");
    }
    let tokens;
    try {
      const exchanged = await oauth2.getToken({ code: code.trim(), codeVerifier });
      tokens = exchanged.tokens;
    } catch {
      return failRedirect("token_exchange_failed");
    }
    const refreshToken = tokens.refresh_token;
    if (!refreshToken?.trim()) {
      return failRedirect("no_refresh_token_retry_with_consent");
    }
    let accountLabel: string | null = null;
    if (tokens.id_token) {
      try {
        const ticket = await oauth2.verifyIdToken({
          idToken: tokens.id_token,
          audience: clientId.trim()
        });
        const claims = ticket.getPayload();
        if (claims?.email_verified === true) {
          accountLabel = claims.email?.trim() || null;
        }
      } catch {
        // Keep the connection usable when an optional account label cannot be verified.
      }
    }
    const scopes =
      typeof tokens.scope === "string"
        ? tokens.scope.split(" ").filter(Boolean)
        : [];
    const payload: GoogleStoredSecretsV1 = { v: 1, refreshToken: refreshToken.trim() };
    if (tokens.access_token) {
      payload.accessToken = tokens.access_token;
    }
    if (tokens.expiry_date != null) {
      payload.accessTokenExpiresAt = new Date(tokens.expiry_date).toISOString();
    }
    const blob = this.secretBox.encryptJson(payload);
    if (st.purpose === "personal") {
      if (!accountLabel || !scopes.includes(GMAIL_SCOPE)) return failRedirect("personal_gmail_permission_required");
      await this.prisma.client.personalGoogleConnection.upsert({
        where: { artistId_operatorId: { artistId: st.artistId, operatorId: operator.id } },
        create: { artistId: st.artistId, operatorId: operator.id, accountLabel, status: "active", scopes, encryptedSecrets: { blob }, useForSending: true },
        update: { accountLabel, status: "active", scopes, encryptedSecrets: { blob }, useForSending: true }
      });
      return reply.code(302).redirect(`${webUrl}/?googleConnected=1`);
    }
    await this.prisma.client.integrationConnection.upsert({
      where: {
        artistId_provider: {
          artistId: st.artistId,
          provider: GOOGLE_CONNECTION_PROVIDER
        }
      },
      create: {
        artistId: st.artistId,
        provider: GOOGLE_CONNECTION_PROVIDER,
        accountLabel,
        status: "active",
        scopes,
        encryptedSecrets: { blob }
      },
      update: {
        accountLabel,
        healthStatus: null, healthCheckedAt: null, healthDetail: null,
        status: "active",
        scopes,
        encryptedSecrets: { blob },
        updatedAt: new Date()
      }
    });
    try {
      await this.queue.enqueueIntegrationConnectionChanged({
        artistId: st.artistId,
        provider: GOOGLE_CONNECTION_PROVIDER
      });
    } catch {
      /* enqueue is best-effort */
    }
    if (st.access === "inbox_read") {
      const reading = scopes.includes(GMAIL_READONLY_SCOPE) ? "on" : "not_granted";
      return reply.code(302).redirect(`${webUrl}/booking-inbox?googleConnected=1&inboxReading=${reading}`);
    }
    return reply.code(302).redirect(`${webUrl}/?googleConnected=1`);
  }
}
