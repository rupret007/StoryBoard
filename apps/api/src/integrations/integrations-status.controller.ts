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
import { googleConnectionStatus } from "./google-connection-status";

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

    const [registry, google] = await Promise.all([
      operator.devBypass ? this.resolver.resolveForDisplay(id).then((display) => display.registry) : this.resolver.resolveForArtist(id),
      googleConnectionStatus(this.prisma.client, this.config, operator, id)
    ]);
    const c = this.config;
    const gmailEnvReady =
      cred(c.get<string>("GOOGLE_CLIENT_ID")) &&
      cred(c.get<string>("GOOGLE_CLIENT_SECRET")) &&
      cred(integrationEnvSlice(c).GOOGLE_OAUTH_REFRESH_TOKEN);
    const bitReady = cred(c.get<string>("BANDSINTOWN_APP_ID"));
    const tmReady = cred(c.get<string>("TICKETMASTER_API_KEY"));

    return {
      artistId: id,
      ...google,
      providers: providerModes(registry),
      envHints: {
        gmail: gmailEnvReady,
        bandsintown: bitReady,
        ticketmaster: tmReady
      }
    };
  }
}
