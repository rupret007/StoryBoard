import { googleMailboxId } from "./google-mailbox-identity";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import type { StoryboardAdapterRegistry } from "./adapters/adapter.types";
import { buildAdapterRegistry, cred, integrationEnvSlice, type IntegrationEnvSlice } from "./build-registry";
import { currentRequestGoogleMode, currentRequestIsDevBypass, DevLoginGoogleBlockedException } from "../auth/dev-login-guard";
import { SecretBox } from "./crypto/secret-box";
import type { GoogleAuthForRegistry } from "./google-auth.types";
import type { GoogleStoredSecretsV1 } from "./google-stored-secrets";
import { GMAIL_READONLY_SCOPE, GOOGLE_CONNECTION_PROVIDER } from "./google-oauth.constants";
import { RealGmailInboxReader, revokeGoogleGrant, type GmailReadOnlyClientFactory, type InboxReaderAdapter } from "./adapters/gmail/gmail-inbox-reader.adapter";
import { RealGmailAdapter } from "./adapters/gmail/real-gmail.adapter";
import { GMAIL_SCOPE } from "./google-oauth.constants";
import { ServiceUnavailableException } from "@nestjs/common";
import { GOOGLE_RECONNECT_REQUIRED_STATUS, withGoogleAuthHealth } from "./google-auth-health";
import { pauseOutboundAdapters, readBandKillSwitches } from "../common/band-kill-switches";

@Injectable()
export class AdapterRegistryResolver {
  private readonly log = new Logger(AdapterRegistryResolver.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBox
  ) {}

  private envSlice(): IntegrationEnvSlice {
    return integrationEnvSlice(this.config);
  }

  /**
   * Adapters for this band. A Dev login request never gets a real Google
   * adapter: when the band has a real connection this throws the 403.
   */
  async resolveForArtist(artistId: string, operatorId?: string | null): Promise<StoryboardAdapterRegistry> {
    if (operatorId) return this.resolveForOperator(artistId, operatorId);
    const registry = await this.resolveBandRegistry(artistId);
    const switches = await readBandKillSwitches(this.prisma, artistId);
    return switches.integrationsPaused ? pauseOutboundAdapters(registry) : registry;
  }

  private async resolveBandRegistry(artistId: string): Promise<StoryboardAdapterRegistry> {
    const env = this.envSlice();
    // A job queued by Dev login has no HTTP request left. It still must not
    // open the band's stored grant or the shared refresh token: mock adapters,
    // and no read of the encrypted token.
    if (currentRequestIsDevBypass() && currentRequestGoogleMode() === "mock") {
      return buildAdapterRegistry({ ...env, GOOGLE_OAUTH_REFRESH_TOKEN: undefined });
    }
    const override = await this.googleOverrideForArtist(artistId, env);
    if (override && currentRequestIsDevBypass()) {
      throw new DevLoginGoogleBlockedException();
    }
    if (override) {
      const registry = buildAdapterRegistry(env, override);
      const onRevoked = () => this.markReconnectRequired(artistId, override.connectionUpdatedAt);
      return {
        ...registry,
        ...(registry.gmail.mode === "real" ? { gmailReplyTracking: override.mailboxId
          ? { kind: "band" as const, mailboxId: override.mailboxId } : { kind: "unverified_band" as const } } : {}),
        gmail: registry.gmail.mode === "real" ? withGoogleAuthHealth(registry.gmail, onRevoked) : registry.gmail,
        ...(registry.calendar.mode === "real" ? { calendarArtistId: artistId } : {}),
        calendar: registry.calendar.mode === "real" ? withGoogleAuthHealth(registry.calendar, onRevoked) : registry.calendar,
        drive: registry.drive.mode === "real" ? withGoogleAuthHealth(registry.drive, onRevoked) : registry.drive
      };
    }
    const registry = buildAdapterRegistry(env);
    return registry.gmail.mode === "real" ? { ...registry, gmailReplyTracking: { kind: "untracked" } } : registry;
  }

  /** Resolve only the outgoing Gmail adapter for the acting operator. Other integrations remain band-scoped. */
  async resolveForOperator(artistId: string, operatorId?: string | null): Promise<StoryboardAdapterRegistry> {
    const registry = await this.resolveForArtist(artistId);
    if (!operatorId || currentRequestIsDevBypass()) return registry;
    const switches = await readBandKillSwitches(this.prisma, artistId);
    if (switches.integrationsPaused) return registry;
    const row = await this.prisma.client.personalGoogleConnection.findUnique({
      where: { artistId_operatorId: { artistId, operatorId } }
    });
    if (!row?.useForSending) return registry;
    const env = this.envSlice();
    const token = this.personalRefreshToken(row, env);
    if (!token) throw new ServiceUnavailableException("Your selected Gmail needs reconnecting. No email was sent.");
    const onRevoked = async () => {
      await this.prisma.client.personalGoogleConnection.updateMany({
        where: { artistId, operatorId, updatedAt: row.updatedAt, status: "active" },
        data: { status: GOOGLE_RECONNECT_REQUIRED_STATUS }
      });
    };
    return { ...registry, gmailMailboxId: googleMailboxId(row.accountLabel), gmailReplyTracking: { kind: "manual" }, gmail: withGoogleAuthHealth(new RealGmailAdapter(env.GOOGLE_CLIENT_ID!, env.GOOGLE_CLIENT_SECRET!, token.trim()), onRevoked) };
  }

  private personalRefreshToken(
    row: { status: string; scopes: string[]; encryptedSecrets: unknown },
    env: IntegrationEnvSlice
  ): string | null {
    const wrap = row.encryptedSecrets as { blob?: unknown } | null;
    if (row.status !== "active" || !row.scopes.includes(GMAIL_SCOPE) || typeof wrap?.blob !== "string" ||
        !this.secretBox.configured() || !cred(env.GOOGLE_CLIENT_ID) || !cred(env.GOOGLE_CLIENT_SECRET)) return null;
    try {
      const token = this.secretBox.decryptJson<GoogleStoredSecretsV1>(wrap.blob).refreshToken;
      return cred(token) ? token.trim() : null;
    } catch {
      return null;
    }
  }

  /**
   * Same as resolveForArtist for showing provider modes. A Dev login request
   * sees the band's Google providers as mock instead of a 403, and
   * `googleBlocked` says why.
   */
  async resolveForDisplay(artistId: string): Promise<{ registry: StoryboardAdapterRegistry; googleBlocked: boolean }> {
    if (currentRequestIsDevBypass()) {
      const env = this.envSlice();
      // A Dev-login job has no HTTP request. Drop the shared refresh token
      // here too, so a display read cannot open real Gmail after the request.
      const registry = currentRequestGoogleMode() === "mock"
        ? buildAdapterRegistry({ ...env, GOOGLE_OAUTH_REFRESH_TOKEN: undefined })
        : buildAdapterRegistry(env);
      return { registry, googleBlocked: true };
    }
    const registry = await this.resolveBandRegistry(artistId);
    return { registry, googleBlocked: false };
  }

  /** Throws the Dev login 403 when this request would reach the band's real Google connection. */
  async assertRealGoogleAllowed(artistId: string): Promise<void> {
    if (!currentRequestIsDevBypass()) return;
    if (await this.googleOverrideForArtist(artistId, this.envSlice())) {
      throw new DevLoginGoogleBlockedException();
    }
  }

  /**
   * True only when this band has an active Google connection that decrypts and
   * can construct adapters. A deployment-wide GOOGLE_OAUTH_REFRESH_TOKEN is not
   * enough — that path is shared across every band.
   */
  async artistHasGoogleConnection(artistId: string, operatorId?: string | null): Promise<boolean> {
    if (operatorId && !currentRequestIsDevBypass()) {
      const row = await this.prisma.client.personalGoogleConnection.findUnique({
        where: { artistId_operatorId: { artistId, operatorId } }
      });
      if (row?.useForSending) return this.personalRefreshToken(row, this.envSlice()) !== null;
    }
    const override = await this.googleOverrideForArtist(artistId, this.envSlice());
    return override != null;
  }

  /**
   * The inbox reader for this band's own Google connection, only when the
   * stored scopes include gmail.readonly. The deployment-wide refresh token is
   * never used to read an inbox, and a Dev login request never reads one.
   */
  async inboxReaderForArtist(artistId: string, clientFactory?: GmailReadOnlyClientFactory): Promise<InboxReaderAdapter | null> {
    if (currentRequestIsDevBypass()) throw new DevLoginGoogleBlockedException();
    const override = await this.googleOverrideForArtist(artistId, this.envSlice());
    if (!override?.scopes || !override.scopes.includes(GMAIL_READONLY_SCOPE)) return null;
    const reader = new RealGmailInboxReader(
      { clientId: override.clientId, clientSecret: override.clientSecret, refreshToken: override.refreshToken },
      clientFactory
    );
    return withGoogleAuthHealth(reader, () => this.markReconnectRequired(artistId, override.connectionUpdatedAt));
  }

  /**
   * Revokes this band's stored Google grant at Google. Returns false when there
   * is no usable stored grant or Google could not be reached; the caller still
   * deletes the stored tokens.
   */
  async revokeGoogleGrantForArtist(artistId: string, revoke: typeof revokeGoogleGrant = revokeGoogleGrant): Promise<boolean> {
    const env = this.envSlice();
    const row = await this.prisma.client.integrationConnection.findUnique({
      where: { artistId_provider: { artistId, provider: GOOGLE_CONNECTION_PROVIDER } },
      select: { encryptedSecrets: true }
    });
    const wrap = row?.encryptedSecrets as { blob?: unknown } | null | undefined;
    if (typeof wrap?.blob !== "string" || !this.secretBox.configured() || !cred(env.GOOGLE_CLIENT_ID) || !cred(env.GOOGLE_CLIENT_SECRET)) return false;
    try {
      const secrets = this.secretBox.decryptJson<GoogleStoredSecretsV1>(wrap.blob);
      if (!cred(secrets.refreshToken)) return false;
      await revoke({ clientId: env.GOOGLE_CLIENT_ID!, clientSecret: env.GOOGLE_CLIENT_SECRET!, refreshToken: secrets.refreshToken.trim() });
      return true;
    } catch {
      this.log.warn(`google grant revoke did not complete for artist ${artistId}`);
      return false;
    }
  }

  /**
   * Google refused this band's stored grant. Only an active connection moves,
   * and the observed version moves, so a fresh reconnect is never undone. Secrets are
   * kept (nothing is deleted); the owner reconnects to replace them.
   */
  async markReconnectRequired(artistId: string, observedUpdatedAt: Date): Promise<boolean> {
    if (!(observedUpdatedAt instanceof Date) || !Number.isFinite(observedUpdatedAt.getTime())) return false;
    const result = await this.prisma.client.integrationConnection.updateMany({
      where: { artistId, provider: GOOGLE_CONNECTION_PROVIDER, status: "active", updatedAt: observedUpdatedAt },
      data: { status: GOOGLE_RECONNECT_REQUIRED_STATUS }
    });
    if (result.count > 0) {
      this.log.warn(`google connection needs reconnect for artist ${artistId}: grant revoked or expired`);
    }
    return result.count > 0;
  }

  private async googleOverrideForArtist(
    artistId: string,
    env: IntegrationEnvSlice
  ): Promise<(GoogleAuthForRegistry & { connectionUpdatedAt: Date; mailboxId: string | null }) | null> {
    const row = await this.prisma.client.integrationConnection.findUnique({
      where: {
        artistId_provider: {
          artistId,
          provider: GOOGLE_CONNECTION_PROVIDER
        }
      }
    });
    if (
      row?.status !== "active" ||
      !row.encryptedSecrets ||
      !this.secretBox.configured() ||
      !cred(env.GOOGLE_CLIENT_ID) ||
      !cred(env.GOOGLE_CLIENT_SECRET)
    ) {
      return null;
    }
    const wrap = row.encryptedSecrets as { blob?: string };
    if (typeof wrap?.blob !== "string") {
      return null;
    }
    try {
      const secrets = this.secretBox.decryptJson<GoogleStoredSecretsV1>(
        wrap.blob
      );
      if (!cred(secrets.refreshToken)) {
        return null;
      }
      const cal =
        cred(env.GOOGLE_CALENDAR_DEFAULT_ID) &&
        env.GOOGLE_CALENDAR_DEFAULT_ID!.trim() !== ""
          ? env.GOOGLE_CALENDAR_DEFAULT_ID!.trim()
          : "primary";
      return {
        clientId: env.GOOGLE_CLIENT_ID!,
        clientSecret: env.GOOGLE_CLIENT_SECRET!,
        refreshToken: secrets.refreshToken.trim(),
        scopes: row.scopes?.length ? [...row.scopes] : [],
        connectionUpdatedAt: row.updatedAt,
        mailboxId: googleMailboxId(row.accountLabel),
        calendarId: cal,
        ...(cred(env.GOOGLE_DRIVE_ROOT_FOLDER_ID)
          ? { driveRootFolderId: env.GOOGLE_DRIVE_ROOT_FOLDER_ID!.trim() }
          : {})
      };
    } catch {
      return null;
    }
  }
}
