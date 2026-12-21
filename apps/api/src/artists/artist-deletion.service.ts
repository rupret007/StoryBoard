import {
  BadRequestException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import type { RequestOperator } from "../auth/request-operator";
import { AdapterRegistryResolver } from "../integrations/adapter-registry.resolver";
import { revokeGoogleGrant } from "../integrations/adapters/gmail/gmail-inbox-reader.adapter";
import { SecretBox } from "../integrations/crypto/secret-box";
import { IntegrationCredentialsService } from "../integrations/integration-credentials.service";
import type { GoogleStoredSecretsV1 } from "../integrations/google-stored-secrets";
import { PrismaService } from "../prisma/prisma.service";

export const BAND_DELETION_GRACE_MS = 14 * 24 * 60 * 60 * 1000;

type GoogleRevoke = typeof revokeGoogleGrant;

@Injectable()
export class ArtistDeletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly registry: AdapterRegistryResolver,
    private readonly secretBox: SecretBox,
    private readonly config: ConfigService,
    private readonly credentials: IntegrationCredentialsService
  ) {}

  async status(artistId: string) {
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { id: true, name: true, deletionRequestedAt: true, deletionScheduledFor: true }
    });
    if (!artist) throw new NotFoundException("Band not found");
    return {
      artistId: artist.id,
      name: artist.name,
      deletionRequestedAt: artist.deletionRequestedAt?.toISOString() ?? null,
      deletionScheduledFor: artist.deletionScheduledFor?.toISOString() ?? null,
      pending: Boolean(artist.deletionRequestedAt && artist.deletionScheduledFor)
    };
  }

  async request(artistId: string, operator: RequestOperator, now = new Date()) {
    const current = await this.status(artistId);
    if (current.pending) return current;
    const deletionScheduledFor = new Date(now.getTime() + BAND_DELETION_GRACE_MS);
    await this.prisma.client.$transaction(async (tx) => {
      const updated = await tx.artist.updateMany({
        where: { id: artistId, deletionRequestedAt: null },
        data: { deletionRequestedAt: now, deletionScheduledFor }
      });
      if (updated.count !== 1) return;
      await this.audit.log({
        artistId,
        aggregateType: "Artist",
        aggregateId: artistId,
        action: "artist.deletion_requested",
        actorLabel: operator.email,
        actorOperatorId: operator.id,
        metadata: { deletionScheduledFor: deletionScheduledFor.toISOString() }
      }, tx);
    });
    return this.status(artistId);
  }

  async cancel(artistId: string, operator: RequestOperator, now = new Date()) {
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { deletionRequestedAt: true, deletionScheduledFor: true }
    });
    if (!artist) throw new NotFoundException("Band not found");
    if (!artist.deletionRequestedAt || !artist.deletionScheduledFor) {
      throw new BadRequestException("This band is not scheduled for deletion.");
    }
    if (artist.deletionScheduledFor.getTime() <= now.getTime()) {
      throw new BadRequestException("The 14-day grace period has ended. Deletion can no longer be cancelled.");
    }
    await this.prisma.client.$transaction(async (tx) => {
      const updated = await tx.artist.updateMany({
        where: {
          id: artistId,
          deletionRequestedAt: { not: null },
          deletionScheduledFor: { gt: now }
        },
        data: { deletionRequestedAt: null, deletionScheduledFor: null }
      });
      if (updated.count !== 1) {
        throw new BadRequestException("The 14-day grace period has ended. Deletion can no longer be cancelled.");
      }
      await this.audit.log({
        artistId,
        aggregateType: "Artist",
        aggregateId: artistId,
        action: "artist.deletion_cancelled",
        actorLabel: operator.email,
        actorOperatorId: operator.id,
        metadata: {}
      }, tx);
    });
    return this.status(artistId);
  }

  async dueArtistIds(now = new Date()): Promise<string[]> {
    return (await this.prisma.client.artist.findMany({
      where: {
        deletionRequestedAt: { not: null },
        deletionScheduledFor: { lte: now }
      },
      select: { id: true }
    })).map((row) => row.id);
  }

  async executeDue(artistId: string, now = new Date(), revoke: GoogleRevoke = revokeGoogleGrant) {
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { id: true, deletionRequestedAt: true, deletionScheduledFor: true }
    });
    if (!artist) return { ok: true, skipped: true, reason: "missing" };
    if (!artist.deletionRequestedAt || !artist.deletionScheduledFor || artist.deletionScheduledFor.getTime() > now.getTime()) {
      return { ok: true, skipped: true, reason: "not_due" };
    }

    await this.revokeCredentials(artistId, revoke);

    await this.prisma.client.$transaction(async (tx) => {
      const locked = await tx.artist.findUnique({
        where: { id: artistId },
        select: { deletionRequestedAt: true, deletionScheduledFor: true }
      });
      if (!locked?.deletionRequestedAt || !locked.deletionScheduledFor || locked.deletionScheduledFor.getTime() > now.getTime()) {
        return;
      }
      await tx.bandEvent.updateMany({
        where: { artistId, bookingAgentHoldReplyId: { not: null } },
        data: { bookingAgentHoldReplyId: null }
      });
      await tx.memberLedgerEntry.deleteMany({ where: { artistId } });
      await tx.settlement.deleteMany({ where: { artistId } });
      await tx.bookingCampaign.deleteMany({ where: { artistId } });
      await tx.$executeRaw`SELECT set_config('storyboard.allow_band_delete', 'on', true)`;
      await this.audit.log({
        artistId,
        aggregateType: "Artist",
        aggregateId: artistId,
        action: "artist.deleted",
        metadata: { deletionScheduledFor: locked.deletionScheduledFor.toISOString() }
      }, tx);
      await tx.artist.delete({ where: { id: artistId } });
    });

    const remaining = await this.prisma.client.artist.findUnique({ where: { id: artistId }, select: { id: true } });
    return { ok: true, deleted: !remaining };
  }

  private async revokeCredentials(artistId: string, revoke: GoogleRevoke) {
    // Commit the wipe before external revocation or a failed cascade can interrupt deletion.
    await this.prisma.client.bandLlmCredential.deleteMany({ where: { artistId } });
    await this.credentials.disconnectAllForDeletion(artistId);
    await this.registry.revokeGoogleGrantForArtist(artistId, revoke);
    await this.revokePersonalGoogle(artistId, revoke);
    const now = new Date();
    await this.prisma.client.calendarFeedToken.updateMany({
      where: { artistId, revokedAt: null },
      data: { revokedAt: now }
    });
    await this.prisma.client.telegramRegistrationToken.updateMany({
      where: { artistId, consumedAt: null },
      data: { consumedAt: now }
    });
    await this.prisma.client.integrationConnection.updateMany({
      where: { artistId },
      data: { status: "disconnected", encryptedSecrets: Prisma.DbNull }
    });
    await this.prisma.client.personalGoogleConnection.deleteMany({ where: { artistId } });
    await this.prisma.client.socialAccount.updateMany({
      where: { artistId },
      data: { status: "disconnected" }
    });
    await this.prisma.client.socialPageSelection.deleteMany({ where: { artistId } });
    await this.prisma.client.artist.updateMany({
      where: { id: artistId },
      data: { telegramUrgentEnabled: false, telegramChatId: null }
    });
  }

  private async revokePersonalGoogle(artistId: string, revoke: GoogleRevoke) {
    const clientId = this.config.get<string>("GOOGLE_CLIENT_ID");
    const clientSecret = this.config.get<string>("GOOGLE_CLIENT_SECRET");
    if (!clientId?.trim() || !clientSecret?.trim() || !this.secretBox.configured()) return;
    const rows = await this.prisma.client.personalGoogleConnection.findMany({
      where: { artistId },
      select: { encryptedSecrets: true }
    });
    for (const row of rows) {
      const wrap = row.encryptedSecrets as { blob?: unknown } | null;
      if (typeof wrap?.blob !== "string") continue;
      try {
        const secrets = this.secretBox.decryptJson<GoogleStoredSecretsV1>(wrap.blob);
        if (secrets.refreshToken?.trim()) {
          await revoke({ clientId, clientSecret, refreshToken: secrets.refreshToken.trim() });
        }
      } catch {
        // Stored tokens are still deleted below even if Google cannot be reached.
      }
    }
  }
}
