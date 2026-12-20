import { Body, Controller, Delete, Patch, Query, UseGuards, BadRequestException } from "@nestjs/common";
import { CurrentOperator } from "../auth/current-operator.decorator";
import { assertNotDevLogin } from "../auth/dev-login-guard";
import { RolePolicyService } from "../auth/role-policy.service";
import { GMAIL_SCOPE, GOOGLE_CONNECTION_PROVIDER } from "./google-oauth.constants";
import { MembershipService } from "../auth/membership.service";
import type { RequestOperator } from "../auth/request-operator";
import { SessionAuthGuard } from "../auth/session-auth.guard";
import { PrismaService } from "../prisma/prisma.service";

@Controller("integrations/google/personal")
@UseGuards(SessionAuthGuard)
export class PersonalGoogleController {
  constructor(private readonly prisma: PrismaService, private readonly membership: MembershipService, private readonly roles: RolePolicyService) {}

  private async key(artistId: string | undefined, operator: RequestOperator) {
    assertNotDevLogin(operator);
    if (!artistId?.trim()) throw new BadRequestException("artistId is required");
    await this.membership.resolveArtistId(operator.id, null, artistId.trim());
    return { artistId: artistId.trim(), operatorId: operator.id };
  }

  @Patch()
  async select(@Query("artistId") artistId: string | undefined, @Body() body: { useForSending?: boolean }, @CurrentOperator() operator: RequestOperator) {
    const key = await this.key(artistId, operator);
    if (typeof body?.useForSending !== "boolean") throw new BadRequestException("Choose a sender.");
    const changed = await this.prisma.client.personalGoogleConnection.updateMany({
      where: { ...key, ...(body.useForSending ? { status: "active" } : {}) },
      data: { useForSending: body.useForSending }
    });
    if (changed.count !== 1) throw new BadRequestException("Connect your Gmail first.");
    return { ok: true };
  }

  @Patch("move-band-connection")
  async moveBandConnection(@Query("artistId") artistId: string | undefined, @CurrentOperator() operator: RequestOperator) {
    const key = await this.key(artistId, operator);
    await this.roles.assertOwner(operator.id, key.artistId);
    await this.prisma.client.$transaction(async (tx) => {
      const band = await tx.integrationConnection.findUnique({
        where: { artistId_provider: { artistId: key.artistId, provider: GOOGLE_CONNECTION_PROVIDER } }
      });
      const existing = await tx.personalGoogleConnection.findUnique({ where: { artistId_operatorId: key } });
      if (existing || !band || band.status !== "active" || !band.encryptedSecrets ||
          !band.scopes.includes(GMAIL_SCOPE) || !band.accountLabel ||
          band.accountLabel.trim().toLowerCase() !== operator.email.trim().toLowerCase()) {
        throw new BadRequestException("This connection cannot be moved to your account.");
      }
      const removed = await tx.integrationConnection.deleteMany({
        where: { id: band.id, updatedAt: band.updatedAt, status: "active" }
      });
      if (removed.count !== 1) throw new BadRequestException("The band connection changed. Refresh and try again.");
      await tx.personalGoogleConnection.create({ data: {
        ...key, accountLabel: band.accountLabel, status: "active", scopes: band.scopes,
        encryptedSecrets: band.encryptedSecrets as object, useForSending: true
      } });
    });
    return { ok: true };
  }

  @Delete()
  async disconnect(@Query("artistId") artistId: string | undefined, @CurrentOperator() operator: RequestOperator) {
    const key = await this.key(artistId, operator);
    await this.prisma.client.personalGoogleConnection.deleteMany({ where: key });
    return { ok: true };
  }
}
