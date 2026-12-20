import { Controller, Get, Headers, Query, Req, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { PrismaService } from "../prisma/prisma.service";
import { AdapterRegistryResolver } from "./adapter-registry.resolver";
import { cred, integrationEnvSlice, providerModes } from "./build-registry";
import { googleOauthConnectConfigured } from "./oauth-configured";
import { GMAIL_READONLY_SCOPE, GOOGLE_CONNECTION_PROVIDER } from "./google-oauth.constants";
import { GOOGLE_RECONNECT_REQUIRED_STATUS } from "./google-auth-health";

@Controller("integrations")
@UseGuards(SessionAuthGuard)
export class IntegrationsStatusController {
  constructor(
    private readonly config: ConfigService,
    private readonly resolver: AdapterRegistryResolver,
    private readonly membership: MembershipService,
    private readonly prisma: PrismaService
  ) {}

  @Get("status")
  async status(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Query("artistId") artistId?: string,
    @Headers("x-artist-id") artistHeader?: string
  ) {
    const id = await this.membership.resolveArtistId(
      operator.id,
      req.storyboardSession ?? null,
      artistHeader,
      artistId
    );

    const devLogin = operator.devBypass === true;
    const [registry, conn] = await Promise.all([
      devLogin ? this.resolver.resolveForDisplay(id).then((display) => display.registry) : this.resolver.resolveForArtist(id),
      this.prisma.client.integrationConnection.findUnique({
        where: {
          artistId_provider: {
            artistId: id,
            provider: GOOGLE_CONNECTION_PROVIDER
          }
        }
      })
    ]);

    const personal = devLogin ? null : await this.prisma.client.personalGoogleConnection.findUnique({
      where: { artistId_operatorId: { artistId: id, operatorId: operator.id } },
      select: { status: true, accountLabel: true, useForSending: true }
    });
    const c = this.config;
    const gmailEnvReady =
      cred(c.get<string>("GOOGLE_CLIENT_ID")) &&
      cred(c.get<string>("GOOGLE_CLIENT_SECRET")) &&
      cred(integrationEnvSlice(c).GOOGLE_OAUTH_REFRESH_TOKEN);
    const scopes = conn?.scopes ?? [];
    const readGranted = scopes.includes(GMAIL_READONLY_SCOPE);
    const replySyncOn = Boolean(this.config.get<boolean>("GMAIL_REPLY_SYNC_ENABLED"));
    const bitReady = cred(c.get<string>("BANDSINTOWN_APP_ID"));
    const tmReady = cred(c.get<string>("TICKETMASTER_API_KEY"));

    return {
      artistId: id,
      personalGoogleConnection: personal,
      canMoveBandGoogleToPersonal: !personal && !devLogin && conn?.status === "active" && Boolean(conn.encryptedSecrets) &&
        Boolean(conn.accountLabel && conn.accountLabel.trim().toLowerCase() === operator.email?.trim().toLowerCase()) && scopes.includes("https://www.googleapis.com/auth/gmail.compose"),
      providers: providerModes(registry),
      googleConnection: {
        status: conn?.status ?? "absent",
        provider: GOOGLE_CONNECTION_PROVIDER,
        scopes: conn?.scopes ?? [],
        accountLabel: conn?.accountLabel ?? null,
        hasEncryptedSecrets: Boolean(conn?.encryptedSecrets),
        reconnectRequired:
          conn?.status === GOOGLE_RECONNECT_REQUIRED_STATUS ||
          (Boolean(this.config.get<boolean>("GMAIL_REPLY_SYNC_ENABLED")) &&
            conn?.status === "active" &&
            !(conn.scopes ?? []).includes(GMAIL_READONLY_SCOPE)),
        readAccessGranted: conn?.status === "active" && readGranted,
        /** Reconnecting should ask for Gmail read again (reply sync or inbox reading needs it). */
        readAccessNeeded:
          (replySyncOn && conn?.status === "active" && !readGranted) ||
          (conn?.status === GOOGLE_RECONNECT_REQUIRED_STATUS && readGranted)
      },
      /** Dev login is a shared preview session: Google connect is refused for it. */
      googleConnectBlocked: devLogin ? ("dev_login" as const) : null,
      envHints: {
        gmail: gmailEnvReady,
        bandsintown: bitReady,
        ticketmaster: tmReady
      },
      googleOauthConfigured: googleOauthConnectConfigured({
        GOOGLE_CLIENT_ID: c.get<string>("GOOGLE_CLIENT_ID"),
        GOOGLE_CLIENT_SECRET: c.get<string>("GOOGLE_CLIENT_SECRET"),
        GOOGLE_REDIRECT_URI: c.get<string>("GOOGLE_REDIRECT_URI"),
        INTEGRATION_SECRETS_ENCRYPTION_KEY: c.get<string>("INTEGRATION_SECRETS_ENCRYPTION_KEY"),
        INTEGRATION_SECRETS_KEYS: c.get<string>("INTEGRATION_SECRETS_KEYS")
      })
    };
  }
}
