import { BadRequestException, Controller, Delete, Headers, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { assertNotDevLogin } from "../auth/dev-login-guard";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { RolePolicyService } from "../auth/role-policy.service";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { IntegrationCredentialsService } from "./integration-credentials.service";
import { isCredentialProvider } from "./provider-credentials";

/** Owner-only credential controls for the open band. Nothing here posts or sends. */
@Controller("integrations/connections")
@UseGuards(SessionAuthGuard)
export class IntegrationConnectionsController {
  constructor(
    private readonly membership: MembershipService,
    private readonly roles: RolePolicyService,
    private readonly credentials: IntegrationCredentialsService
  ) {}

  private async ownerArtist(operator: RequestOperator, req: FastifyRequest, header?: string) {
    assertNotDevLogin(operator);
    const artistId = await this.membership.resolveArtistId(operator.id, req.storyboardSession ?? null, header);
    await this.roles.assertOwner(operator.id, artistId);
    return artistId;
  }

  /** Revokes at the provider, then deletes this band's stored credential rows. */
  @Delete(":provider")
  @HttpCode(200)
  async disconnect(
    @Param("provider") provider: string,
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    if (!isCredentialProvider(provider)) throw new BadRequestException("Unknown connection. Nothing was changed.");
    const artistId = await this.ownerArtist(operator, req, header);
    return this.credentials.disconnect(artistId, provider, { label: operator.email, operatorId: operator.id });
  }

  /** Read-only token health for this band's stored connections. */
  @Post("health")
  @HttpCode(200)
  async health(
    @CurrentOperator() operator: RequestOperator,
    @Req() req: FastifyRequest,
    @Headers("x-artist-id") header?: string
  ) {
    const artistId = await this.ownerArtist(operator, req, header);
    return this.credentials.checkBand(artistId, { actor: { label: operator.email, operatorId: operator.id } });
  }
}
