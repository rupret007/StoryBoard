import { randomBytes } from "node:crypto";
import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  Controller,
  Get,
  HttpException,
  Query,
  Res,
  ServiceUnavailableException,
  UseFilters,
  UseGuards
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { BaseExceptionFilter, HttpAdapterHost } from "@nestjs/core";
import type { FastifyReply, FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { assertNotDevLogin, DevLoginGoogleBlockedException } from "../auth/dev-login-guard";
import { MembershipService } from "../auth/membership.service";
import { RolePolicyService } from "../auth/role-policy.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { PrismaService } from "../prisma/prisma.service";
import { SecretBox } from "./crypto/secret-box";
import { createPkcePair, googleAuthorizeQuery } from "./google-oauth.constants";
import { OAuthPkceStore } from "./oauth-pkce-store";
import { signOAuthState } from "./oauth-state";

const browserConnectErrors: Record<number, string> = {
  400: "band_unavailable",
  401: "session_mismatch",
  403: "not_authorized",
  404: "band_unavailable",
  503: "oauth_not_configured"
};

@Catch(HttpException)
class GoogleAuthorizeBrowserFilter extends BaseExceptionFilter {
  constructor(adapter: HttpAdapterHost, private readonly config: ConfigService) {
    super(adapter.httpAdapter);
  }

  override catch(error: HttpException, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reason = error instanceof DevLoginGoogleBlockedException ? "dev_login_blocked" : browserConnectErrors[error.getStatus()];
    if (reason && request.headers.accept?.split(",").some((media) => media.split(";")[0]?.trim() === "text/html")) {
      const url = new URL("/", this.config.getOrThrow<string>("WEB_URL"));
      url.searchParams.set("googleError", reason);
      http.getResponse<FastifyReply>().code(302).redirect(url.toString());
      return;
    }
    super.catch(error, host);
  }
}

@Controller("integrations")
@UseGuards(SessionAuthGuard)
export class IntegrationsGoogleLinkController {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBox,
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly pkce: OAuthPkceStore
  ) {}

  @Get("google/authorize")
  @UseFilters(GoogleAuthorizeBrowserFilter)
  async authorize(
    @Query("artistId") artistId: string | undefined,
    @CurrentOperator() operator: RequestOperator,
    @Res({ passthrough: false }) reply: FastifyReply,
    @Query("access") access?: string,
    @Query("purpose") purpose?: string
  ) {
    if (!artistId?.trim()) {
      throw new BadRequestException("artistId is required");
    }
    const id = artistId.trim();
    assertNotDevLogin(operator);
    await this.membership.resolveArtistId(operator.id, null, id);
    if (purpose !== undefined && purpose !== "personal") throw new BadRequestException("Invalid connection purpose.");
    if (purpose !== "personal") await this.roles.assertOwner(operator.id, id);
    if (purpose === "personal" && access !== undefined) throw new BadRequestException("Personal connections support sending only.");
    if (access !== undefined && access !== "inbox_read") {
      throw new BadRequestException("access must be inbox_read when set");
    }
    const inboxRead = access === "inbox_read";
    const clientId = this.config.get<string | undefined>("GOOGLE_CLIENT_ID");
    const clientSecret = this.config.get<string | undefined>(
      "GOOGLE_CLIENT_SECRET"
    );
    const redirectUri = this.config.get<string | undefined>(
      "GOOGLE_REDIRECT_URI"
    );
    if (!clientId?.trim() || !clientSecret?.trim() || !redirectUri?.trim()) {
      throw new ServiceUnavailableException(
        "Google OAuth client is not configured (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI)"
      );
    }
    if (!this.secretBox.configured()) {
      throw new ServiceUnavailableException(
        "INTEGRATION_SECRETS_ENCRYPTION_KEY must be set to connect Google"
      );
    }
    const artistRow = await this.prisma.client.artist.findUnique({
      where: { id }
    });
    if (!artistRow) {
      throw new BadRequestException("Artist not found");
    }
    const sessionSecret = this.config.getOrThrow<string>("SESSION_SECRET");
    const pkce = createPkcePair();
    const nonce = randomBytes(32).toString("base64url");
    await this.pkce.put(nonce, pkce.verifier, 15 * 60);
    const state = signOAuthState(
      {
        artistId: id,
        issuedAt: Date.now(),
        operatorId: operator.id,
        ...(purpose === "personal" ? { purpose: "personal" as const } : {}),
        nonce,
        ...(inboxRead ? { access: "inbox_read" as const } : {})
      },
      sessionSecret
    );
    const params = googleAuthorizeQuery({
      clientId: clientId.trim(),
      redirectUri: redirectUri.trim(),
      state,
      inboxRead,
      personal: purpose === "personal",
      codeChallenge: pkce.challenge
    });
    const url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    reply.code(302).redirect(url);
  }
}
