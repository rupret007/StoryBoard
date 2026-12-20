import { ForbiddenException, Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { SocialPlatform } from "@storyboard/shared";
import { AuditService } from "../audit/audit.service";
import { Prisma } from "../generated/prisma/client";
import { AuditSeverity } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";
import { SecretBox } from "./crypto/secret-box";
import {
  CREDENTIAL_PROVIDERS,
  checkProviderCredential,
  grantClientId,
  providerLabel,
  revokeProviderCredential,
  type CredentialProvider,
  type FetchLike,
  type ProviderClientEnv,
  type RevokeOutcome,
  type StoredProviderSecrets,
  type TokenHealth
} from "./provider-credentials";

/** Test seam for provider calls. Production uses global fetch. */
export const PROVIDER_CALLS = Symbol("PROVIDER_CALLS");
export type ProviderCalls = { fetch?: FetchLike };

const PLATFORMS_BY_PROVIDER: Record<CredentialProvider, SocialPlatform[]> = {
  google: [],
  meta: ["facebook", "instagram"],
  youtube_publish: ["youtube"],
  tiktok: ["tiktok"]
};

const REVOKE_SENTENCE: Record<RevokeOutcome, string> = {
  revoked: "The provider confirmed the access was removed.",
  already_revoked: "The provider had already removed this access.",
  not_confirmed: "The provider did not confirm the removal. Remove BandDuder in that account's app settings to be sure.",
  no_token: "No usable token was saved, so there was nothing to revoke at the provider.",
  kept_shared_grant: "Another band you manage uses this provider login, so its grant was kept. Remove BandDuder in that account's app settings to stop all bands."
};

type Actor = { label: string; operatorId: string };

@Injectable()
export class IntegrationCredentialsService {
  private readonly log = new Logger(IntegrationCredentialsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly secretBox: SecretBox,
    @Optional() @Inject(PROVIDER_CALLS) private readonly calls: ProviderCalls | null = null
  ) {}

  env(): ProviderClientEnv {
    return {
      GOOGLE_CLIENT_ID: this.config.get<string>("GOOGLE_CLIENT_ID"),
      GOOGLE_CLIENT_SECRET: this.config.get<string>("GOOGLE_CLIENT_SECRET"),
      YOUTUBE_CLIENT_ID: this.config.get<string>("YOUTUBE_CLIENT_ID"),
      YOUTUBE_CLIENT_SECRET: this.config.get<string>("YOUTUBE_CLIENT_SECRET"),
      TIKTOK_CLIENT_KEY: this.config.get<string>("TIKTOK_CLIENT_KEY"),
      TIKTOK_CLIENT_SECRET: this.config.get<string>("TIKTOK_CLIENT_SECRET")
    };
  }

  private async assertOwner(artistId: string, operatorId: string | null | undefined) {
    if (!operatorId) throw new ForbiddenException("Only an owner can disconnect an account.");
    const membership = await this.prisma.client.artistMembership.findUnique({
      where: { operatorId_artistId: { operatorId, artistId } }
    });
    if (membership?.role !== "owner") throw new ForbiddenException("Only an owner can disconnect an account.");
  }

  private readSecrets(encrypted: unknown): StoredProviderSecrets | null {
    const blob = encrypted && typeof encrypted === "object" ? (encrypted as { blob?: unknown }).blob : null;
    if (typeof blob !== "string" || !this.secretBox.configured()) return null;
    try {
      return this.secretBox.decryptJson<StoredProviderSecrets>(blob);
    } catch {
      return null;
    }
  }

  /**
   * True when another stored row may hold the same provider grant: the actor
   * belongs to another band with the same provider on the same OAuth client,
   * or (Google) a personal Gmail row names the same account. Revoking would
   * cut that band off too, so the grant is kept.
   */
  private async grantShared(artistId: string, provider: CredentialProvider, accountLabel: string | null, operatorId: string) {
    const env = this.env();
    const family = grantClientId(provider, env);
    const siblingProviders = CREDENTIAL_PROVIDERS.filter((row) => grantClientId(row, env) === family);
    const memberships = await this.prisma.client.artistMembership.findMany({
      where: { operatorId, artistId: { not: artistId } },
      select: { artistId: true }
    });
    const otherBands = memberships.map((row) => row.artistId);
    const sameBandOthers = siblingProviders.filter((row) => row !== provider);
    const scopes = [
      ...(otherBands.length ? [{ artistId: { in: otherBands } }] : []),
      ...(sameBandOthers.length ? [{ artistId, provider: { in: sameBandOthers } }] : [])
    ];
    const sibling = scopes.length
      ? await this.prisma.client.integrationConnection.findFirst({
          where: { provider: { in: siblingProviders }, encryptedSecrets: { not: Prisma.DbNull }, OR: scopes },
          select: { id: true }
        })
      : null;
    if (sibling) return true;
    if ((provider === "google" || provider === "youtube_publish") && accountLabel?.trim()) {
      const personal = await this.prisma.client.personalGoogleConnection.findFirst({
        where: { accountLabel: { equals: accountLabel.trim(), mode: "insensitive" } },
        select: { artistId: true }
      });
      if (personal) return true;
    }
    return false;
  }

  /**
   * Owner-only. Revokes the band's grant at the provider, then deletes the
   * stored credential rows (the connection and any Facebook Page picker
   * payloads) and marks the linked social accounts disconnected. A provider
   * error never keeps the tokens: local rows are always removed.
   */
  async disconnect(artistId: string, provider: CredentialProvider, actor: Actor) {
    await this.assertOwner(artistId, actor.operatorId);
    return this.disconnectProvider(artistId, provider, actor, false);
  }

  /**
   * Band deletion has no owner session. Revoke each stored provider grant
   * unless another band still needs it, then delete this band's local rows.
   */
  async disconnectAllForDeletion(artistId: string) {
    const actor = { label: "band-deletion", operatorId: "" };
    for (const provider of CREDENTIAL_PROVIDERS) {
      await this.disconnectProvider(artistId, provider, actor, true);
    }
  }

  private async grantSharedWithOtherBand(
    artistId: string,
    provider: CredentialProvider,
    accountLabel: string | null
  ) {
    const env = this.env();
    const family = grantClientId(provider, env);
    const siblingProviders = CREDENTIAL_PROVIDERS.filter((row) => grantClientId(row, env) === family);
    const sameBandOthers = siblingProviders.filter((row) => row !== provider);
    const otherBand = accountLabel?.trim()
      ? await this.prisma.client.integrationConnection.findFirst({
          where: {
            artistId: { not: artistId },
            provider: { in: siblingProviders },
            encryptedSecrets: { not: Prisma.DbNull },
            accountLabel: { equals: accountLabel.trim(), mode: "insensitive" }
          },
          select: { id: true }
        })
      : null;
    if (otherBand) return true;
    if (sameBandOthers.length) {
      const sibling = await this.prisma.client.integrationConnection.findFirst({
        where: {
          artistId,
          provider: { in: sameBandOthers },
          encryptedSecrets: { not: Prisma.DbNull }
        },
        select: { id: true }
      });
      if (sibling) return true;
    }
    if ((provider === "google" || provider === "youtube_publish") && accountLabel?.trim()) {
      const personal = await this.prisma.client.personalGoogleConnection.findFirst({
        where: {
          artistId: { not: artistId },
          accountLabel: { equals: accountLabel.trim(), mode: "insensitive" }
        },
        select: { artistId: true }
      });
      if (personal) return true;
    }
    return false;
  }

  private async disconnectProvider(
    artistId: string,
    provider: CredentialProvider,
    actor: Actor,
    forDeletion: boolean
  ) {
    const connection = await this.prisma.client.integrationConnection.findUnique({
      where: { artistId_provider: { artistId, provider } },
      select: { id: true, accountLabel: true, encryptedSecrets: true }
    });
    const secrets = connection ? this.readSecrets(connection.encryptedSecrets) : null;
    let revoke: RevokeOutcome = connection?.encryptedSecrets ? "not_confirmed" : "no_token";
    if (secrets) {
      const shared = forDeletion
        ? await this.grantSharedWithOtherBand(artistId, provider, connection?.accountLabel ?? null)
        : await this.grantShared(artistId, provider, connection?.accountLabel ?? null, actor.operatorId);
      revoke = shared
        ? "kept_shared_grant"
        : await revokeProviderCredential({
            provider,
            secrets,
            env: this.env(),
            ...this.calls
          });
    }
    const platforms = PLATFORMS_BY_PROVIDER[provider];
    const result = await this.prisma.client.$transaction(async (tx) => {
      const connections = await tx.integrationConnection.deleteMany({ where: { artistId, provider } });
      const pageSelections = provider === "meta"
        ? await tx.socialPageSelection.deleteMany({ where: { artistId } })
        : { count: 0 };
      const accounts = platforms.length
        ? await tx.socialAccount.updateMany({
            where: { artistId, platform: { in: platforms }, status: { not: "disconnected" } },
            data: { status: "disconnected" }
          })
        : { count: 0 };
      await this.audit.log({
        artistId,
        severity: revoke === "not_confirmed" ? AuditSeverity.warning : AuditSeverity.info,
        aggregateType: "IntegrationConnection",
        aggregateId: connection?.id ?? `${artistId}:${provider}`,
        action: "integration.disconnected",
        actorLabel: actor.label,
        actorOperatorId: actor.operatorId || null,
        metadata: {
          provider,
          revoke,
          deletedConnections: connections.count,
          deletedPageSelections: pageSelections.count,
          disconnectedAccounts: accounts.count,
          platforms
        }
      }, tx);
      return { connections: connections.count, pageSelections: pageSelections.count, accounts: accounts.count };
    });
    if (revoke === "not_confirmed") {
      this.log.warn(`provider revoke not confirmed for artist ${artistId} provider ${provider}; local credentials deleted`);
    }
    return {
      provider,
      revoke,
      deleted: { connections: result.connections, pageSelections: result.pageSelections },
      disconnectedAccounts: result.accounts,
      message: `${providerLabel(provider)} is disconnected from this band. ${REVOKE_SENTENCE[revoke]} Nothing was posted or sent.`
    };
  }

  /** Bands with at least one active stored credential, for the scheduled health scan. */
  async healthScanTargets(): Promise<string[]> {
    const rows = await this.prisma.client.integrationConnection.groupBy({
      by: ["artistId"],
      where: { status: "active", provider: { in: [...CREDENTIAL_PROVIDERS] }, encryptedSecrets: { not: Prisma.DbNull } }
    });
    return rows.map((row) => row.artistId);
  }

  async checkOne(provider: CredentialProvider, encrypted: unknown, status: string): Promise<TokenHealth> {
    if (status !== "active") return { status: "needs_reconnect", detail: `This ${providerLabel(provider)} connection is not active. Reconnect it.` };
    const secrets = this.readSecrets(encrypted);
    if (!secrets) {
      return { status: "unreadable", detail: "The saved connection cannot be read with the configured keys. Reconnect before a live post." };
    }
    return checkProviderCredential({
      provider,
      secrets,
      env: this.env(),
      ...(this.calls?.fetch ? { fetch: this.calls.fetch } : {})
    });
  }

  /**
   * Checks every stored credential for one band and records the result on
   * the row. Connection status and tokens are unchanged. A change to an
   * unhealthy state writes one audit event; repeats do not.
   */
  async checkBand(artistId: string, options: { providers?: CredentialProvider[]; actor?: Actor } = {}) {
    const providers = options.providers ?? [...CREDENTIAL_PROVIDERS];
    const connections = await this.prisma.client.integrationConnection.findMany({
      where: { artistId, provider: { in: providers } },
      select: { id: true, provider: true, status: true, encryptedSecrets: true, healthStatus: true, updatedAt: true }
    });
    const checks: Array<{ provider: CredentialProvider; ok: boolean; status: TokenHealth["status"]; detail: string }> = [];
    for (const connection of connections) {
      const provider = connection.provider as CredentialProvider;
      const health = await this.checkOne(provider, connection.encryptedSecrets, connection.status);
      // Ignore a response that raced a reconnect, disconnect or another
      // scan. updatedAt identifies the grant for Google auth failure handling.
      const recorded = await this.prisma.client.$transaction(async (tx) => {
        const change = await tx.integrationConnection.updateMany({
          where: { id: connection.id, artistId, updatedAt: connection.updatedAt, healthStatus: connection.healthStatus },
          data: { healthStatus: health.status, healthCheckedAt: new Date(), healthDetail: health.detail, updatedAt: connection.updatedAt }
        });
        if (!change.count) return false;
        if (health.status !== "healthy" && connection.healthStatus !== health.status) {
          await this.audit.log({
            artistId,
            severity: AuditSeverity.warning,
            aggregateType: "IntegrationConnection",
            aggregateId: connection.id,
            action: "integration.token_health.changed",
            actorLabel: options.actor?.label ?? "token-health",
            actorOperatorId: options.actor?.operatorId ?? null,
            metadata: { provider, from: connection.healthStatus ?? null, to: health.status }
          }, tx);
        }
        return true;
      });
      if (!recorded) continue;
      checks.push({ provider, ok: health.status === "healthy", status: health.status, detail: health.detail });
    }
    return { artistId, checks };
  }
}
