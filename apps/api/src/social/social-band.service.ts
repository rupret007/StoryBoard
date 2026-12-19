import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import {
  buildMetricoolHandoff,
  isDemoBand,
  metricoolBandRecordSchema,
  metricoolSyncSchema,
  parseEnabledSocialPlatforms,
  readMetricoolBandRecord,
  resolveBandSocialVoice,
  resolveSocialVoice,
  sanitizeMetricoolAnalytics,
  SOCIAL_VOICE_KEYS,
  storedAdapterMode,
  withMetricoolBandRecord,
  type MetaPageCandidate,
  type SocialAdapterMode
} from "@storyboard/shared";
import { AuditSeverity } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { SecretBox } from "../integrations/crypto/secret-box";
import { PrismaService } from "../prisma/prisma.service";
import { socialAdapterMode } from "./social-credentials";
import { SocialExecutionService } from "./social-execution.service";
import { SocialMediaService } from "./social-media.service";
import { assertSocialOwner } from "./social-owner";
import { META_CONNECTION_PROVIDER } from "./social.constants";

const voiceWriteSchema = z.object({
  voiceKey: z.enum(SOCIAL_VOICE_KEYS),
  toneDescription: z.string().trim().min(1).max(500),
  toneRules: z.array(z.string().trim().min(1).max(200)).max(20),
  bannedPhrases: z.array(z.string().trim().min(1).max(80)).max(40),
  bannedTopics: z.array(z.string().trim().min(1).max(80)).max(20),
  emojiTolerance: z.number().int().min(0).max(10),
  confirmedFacts: z.array(z.string().trim().min(1).max(200)).max(20)
});

const handoffRequestSchema = z.object({
  publicationAt: z.string().datetime().optional(),
  timeZone: z.string().trim().min(1).max(80).optional()
});

const pageBindSchema = z.object({ pageId: z.string().trim().min(1).max(80) });
const adapterWriteSchema = z.object({ mode: z.enum(["mock", "real"]) });
const metricoolWriteSchema = z.object({ blogId: z.string().trim().max(20) });

type Actor = { label: string; operatorId: string };

@Injectable()
export class SocialBandService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly secretBox: SecretBox,
    private readonly execution: SocialExecutionService,
    private readonly media: SocialMediaService
  ) {}

  async setupDemoAccounts(artistId: string, actor: Actor) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    const artist = await this.prisma.client.artist.findUniqueOrThrow({ where: { id: artistId } });
    const globalMode = socialAdapterMode(this.execution.env());
    const bandMode = storedAdapterMode(artist.socialAdapterMode);
    if (!isDemoBand(artist) && bandMode === "real" && globalMode === "real") {
      throw new BadRequestException("This band is set to live publishing. Connect the real accounts instead of demo accounts.");
    }
    const voiceKey = resolveSocialVoice(artist.name);
    const platforms = parseEnabledSocialPlatforms(this.execution.env().SOCIAL_ENABLED_PLATFORMS);
    for (const platform of platforms) {
      await this.prisma.client.socialAccount.upsert({
        where: { artistId_platform: { artistId, platform } },
        create: {
          artistId,
          platform,
          accountLabel: `${artist.name} ${platform}`,
          externalAccountId: `mock-${platform}-${artistId.slice(-6)}`,
          voiceKey,
          status: "active",
          adapterMode: "mock",
          handle: artist.name.toLowerCase().replace(/\s+/g, "")
        },
        update: {}
      });
    }
    await this.audit.log({
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "SocialAccount",
      aggregateId: artistId,
      action: "social.demo_accounts.ready",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: { platforms, publishes: false }
    });
    return { platforms, adapterMode: "mock" as const, publishes: false as const };
  }

  async saveVoice(artistId: string, raw: unknown, actor: Actor) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    const input = voiceWriteSchema.parse(raw);
    const artist = await this.prisma.client.artist.findUniqueOrThrow({ where: { id: artistId } });
    const saved = await this.prisma.client.socialVoiceProfile.upsert({
      where: { artistId },
      create: { artistId, ...input },
      update: input
    });
    const voice = resolveBandSocialVoice({ bandName: artist.name, saved });
    await this.audit.log({
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "SocialVoiceProfile",
      aggregateId: saved.id,
      action: "social.voice.saved",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: { voiceKey: voice.voiceKey, source: "saved" }
    });
    return voice;
  }

  async setAdapterMode(artistId: string, raw: unknown, actor: Actor) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    const input = adapterWriteSchema.parse(raw);
    const artist = await this.prisma.client.artist.findUniqueOrThrow({ where: { id: artistId } });
    if (isDemoBand(artist) && input.mode === "real") {
      throw new BadRequestException("Demo Band stays simulated.");
    }
    const mode: SocialAdapterMode = input.mode;
    await this.prisma.client.$transaction(async (tx) => {
      await tx.artist.update({ where: { id: artistId }, data: { socialAdapterMode: mode } });
      await tx.socialAccount.updateMany({ where: { artistId }, data: { adapterMode: mode } });
      await tx.auditEvent.create({
        data: {
          artistId,
          severity: AuditSeverity.info,
          aggregateType: "Artist",
          aggregateId: artistId,
          action: "social.adapter_mode.saved",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: { mode }
        }
      });
    });
    const globalMode = socialAdapterMode(this.execution.env());
    return {
      bandAdapterMode: mode,
      adapterMode: isDemoBand(artist) ? "mock" as const : mode === "real" && globalMode === "real" ? "real" as const : "mock" as const
    };
  }

  async saveMetricool(artistId: string, raw: unknown, actor: Actor) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    const input = metricoolWriteSchema.parse(raw);
    const artist = await this.prisma.client.artist.findUniqueOrThrow({
      where: { id: artistId },
      select: { socialMetadata: true }
    });
    const blogId = input.blogId.trim();
    if (blogId) {
      // Best-effort check only: two concurrent saves of the same new blogId could both pass this
      // and race past each other. No unique DB constraint exists on a JSON path, so this stays simple.
      const collision = await this.prisma.client.artist.findFirst({
        where: {
          id: { not: artistId },
          socialMetadata: { path: ["metricool", "blogId"], equals: blogId }
        },
        select: { id: true }
      });
      if (collision) {
        throw new ConflictException("That Metricool blog id is already saved for another band. Nothing was saved.");
      }
    }
    const record = blogId
      ? metricoolBandRecordSchema.parse({
          blogId,
          verifiedAt: new Date().toISOString(),
          verifiedBy: actor.label
        })
      : null;
    const socialMetadata = withMetricoolBandRecord(artist.socialMetadata, record);
    await this.prisma.client.artist.update({
      where: { id: artistId },
      data: { socialMetadata: JSON.parse(JSON.stringify(socialMetadata)) }
    });
    await this.audit.log({
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "Artist",
      aggregateId: artistId,
      action: "social.metricool.saved",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: { blogId: record?.blogId ?? null, cleared: !record }
    });
    return { metricool: record };
  }

  async handoff(artistId: string, postId: string, raw: unknown, actor: Actor) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    const request = handoffRequestSchema.parse(raw ?? {});
    const artist = await this.prisma.client.artist.findUniqueOrThrow({
      where: { id: artistId },
      select: { socialMetadata: true }
    });
    const metricool = readMetricoolBandRecord(artist.socialMetadata);
    if (!metricool) throw new BadRequestException("Save a Metricool blog id before copying a handoff. Nothing was scheduled.");
    const post = await this.execution.requirePost(artistId, postId);
    const approval = post.approval;
    if (!approval?.approvedAt || !["approved", "executed"].includes(approval.status)) {
      throw new BadRequestException("Approve this drop before copying a Metricool handoff. Nothing was scheduled.");
    }
    const publicationAt = request.publicationAt ? new Date(request.publicationAt) : new Date(Date.now() + 60 * 60 * 1000);
    if (Number.isNaN(publicationAt.getTime()) || publicationAt.getTime() <= Date.now()) {
      throw new BadRequestException("Pick a future time for the Metricool handoff. Nothing was scheduled.");
    }
    const mediaUrls = post.mediaAsset
      ? [post.mediaAsset.storageKey ? this.media.hostedUrl(post.mediaAsset.id) : post.mediaAsset.publicUrl]
      : [];
    const handoff = buildMetricoolHandoff({
      blogId: metricool.blogId,
      publicationAt,
      timeZone: request.timeZone ?? "America/Chicago",
      note: post.note,
      mediaUrls,
      targets: post.targets.map((target) => ({
        platform: target.platform,
        enabled: target.enabled,
        caption: target.caption,
        title: target.title,
        tags: target.tags,
        mediaKind: target.mediaKind ?? post.mediaAsset?.kind ?? null
      }))
    });
    await this.audit.log({
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "SocialPost",
      aggregateId: post.id,
      action: "social.metricool.handoff",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: {
        blogId: metricool.blogId,
        platforms: handoff.info.providers.map((row) => row.network),
        publishes: false,
        markedPosted: false
      }
    });
    return { ...handoff, postStatus: post.status };
  }

  async sync(artistId: string, postId: string, raw: unknown, actor: Actor) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    const input = metricoolSyncSchema.parse(raw);
    const post = await this.execution.requirePost(artistId, postId);
    if (post.status === "posted") {
      throw new ConflictException("This drop is already recorded as posted. Nothing was changed.");
    }
    if (input.blogId) {
      const artist = await this.prisma.client.artist.findUniqueOrThrow({
        where: { id: artistId },
        select: { socialMetadata: true }
      });
      const metricool = readMetricoolBandRecord(artist.socialMetadata);
      if (!metricool) {
        throw new ConflictException("Save a Metricool blog id for this band before syncing. Nothing was changed.");
      }
      if (metricool.blogId !== input.blogId) {
        throw new ConflictException("That Metricool blog id does not match the one saved for this band. Nothing was changed.");
      }
    }
    const metrics = input.analytics ? sanitizeMetricoolAnalytics(input.analytics.metrics) : null;
    await this.prisma.client.$transaction(async (tx) => {
      if (input.metricoolPostId) {
        await tx.socialPost.update({
          where: { id: post.id },
          data: { status: "scheduled_in_metricool", metricoolPostId: input.metricoolPostId }
        });
        for (const target of post.targets) {
          if (!["facebook", "instagram", "youtube"].includes(target.platform) || !target.enabled) continue;
          if (target.externalPostId?.trim()) continue;
          await tx.socialPostTarget.update({
            where: { id: target.id },
            data: { externalPostId: input.metricoolPostId, status: "scheduled_in_metricool" }
          });
        }
      }
      if (input.analytics && metrics) {
        await tx.socialAnalyticsSnapshot.create({
          data: {
            artistId,
            platform: "metricool",
            capturedAt: new Date(input.analytics.capturedAt),
            metrics
          }
        });
      }
      await tx.auditEvent.create({
        data: {
          artistId,
          severity: AuditSeverity.info,
          aggregateType: "SocialPost",
          aggregateId: post.id,
          action: "social.metricool.sync",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: {
            metricoolPostId: input.metricoolPostId ?? null,
            analytics: Boolean(metrics),
            status: input.metricoolPostId ? "scheduled_in_metricool" : post.status,
            markedPosted: false
          }
        }
      });
    });
    return this.execution.getPost(artistId, postId);
  }

  async listPages(artistId: string, selectionId: string, operatorId: string) {
    await assertSocialOwner(this.prisma.client, artistId, operatorId);
    const selection = await this.requireSelection(artistId, selectionId, operatorId);
    const stored = this.readSelection(selection.encryptedPayload);
    return {
      selectionId: selection.id,
      expiresAt: selection.expiresAt.toISOString(),
      pages: stored.pages.map((page) => ({
        id: page.id,
        name: page.name,
        instagramUsername: page.instagramUsername ?? null
      }))
    };
  }

  async bindPage(artistId: string, selectionId: string, raw: unknown, actor: Actor) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    const input = pageBindSchema.parse(raw);
    const selection = await this.requireSelection(artistId, selectionId, actor.operatorId);
    const stored = this.readSelection(selection.encryptedPayload);
    const page = stored.pages.find((row) => row.id === input.pageId);
    if (!page) throw new BadRequestException("That Page is not in this login. Nothing was saved.");
    const artist = await this.prisma.client.artist.findUniqueOrThrow({ where: { id: artistId } });
    const accountMode: SocialAdapterMode = isDemoBand(artist) || storedAdapterMode(artist.socialAdapterMode) !== "real" ? "mock" : "real";
    const voiceKey = resolveSocialVoice(artist.name);
    const accounts = [
      { platform: "facebook" as const, externalAccountId: page.id, accountLabel: page.name },
      ...(page.instagramBusinessId && page.instagramUsername
        ? [{ platform: "instagram" as const, externalAccountId: page.instagramBusinessId, accountLabel: page.instagramUsername }]
        : [])
    ];
    await this.prisma.client.$transaction(async (tx) => {
      const consumed = await tx.socialPageSelection.updateMany({
        where: { id: selection.id, consumedAt: null, expiresAt: { gt: new Date() } },
        data: { consumedAt: new Date() }
      });
      if (consumed.count !== 1) throw new ConflictException("That Page list was already used. Nothing was saved.");
      await tx.integrationConnection.upsert({
        where: { artistId_provider: { artistId, provider: META_CONNECTION_PROVIDER } },
        create: {
          artistId,
          provider: META_CONNECTION_PROVIDER,
          status: "active",
          accountLabel: page.name,
          scopes: stored.scopes,
          encryptedSecrets: {
            blob: this.secretBox.encryptJson({
              v: 1,
              accessToken: stored.userAccessToken,
              pageAccessToken: page.accessToken,
              pageId: page.id,
              instagramBusinessId: page.instagramBusinessId ?? undefined
            })
          }
        },
        update: {
          status: "active",
          accountLabel: page.name,
          scopes: stored.scopes,
          encryptedSecrets: {
            blob: this.secretBox.encryptJson({
              v: 1,
              accessToken: stored.userAccessToken,
              pageAccessToken: page.accessToken,
              pageId: page.id,
              instagramBusinessId: page.instagramBusinessId ?? undefined
            })
          }
        }
      });
      for (const account of accounts) {
        await tx.socialAccount.upsert({
          where: { artistId_platform: { artistId, platform: account.platform } },
          create: { artistId, ...account, voiceKey, status: "active", scopes: stored.scopes, adapterMode: accountMode },
          update: { ...account, voiceKey, status: "active", scopes: stored.scopes, adapterMode: accountMode }
        });
      }
      await tx.auditEvent.create({
        data: {
          artistId,
          severity: AuditSeverity.info,
          aggregateType: "SocialPageSelection",
          aggregateId: selection.id,
          action: "social.connection.connected",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: { provider: META_CONNECTION_PROVIDER, pageId: page.id, platforms: accounts.map((row) => row.platform) }
        }
      });
    });
    return { connected: "page_selected" as const, pageName: page.name, instagram: page.instagramUsername ?? null };
  }

  async checkConnections(artistId: string, actor: Actor) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    const connections = await this.prisma.client.integrationConnection.findMany({
      where: { artistId, provider: { in: ["meta", "youtube_publish"] } }
    });
    const checks = [];
    for (const connection of connections) {
      checks.push(await this.checkOne(connection.provider, connection.encryptedSecrets, connection.status));
    }
    if (!checks.length) {
      checks.push({ provider: "meta", ok: false, detail: "No Facebook or YouTube connection is saved for this band." });
    }
    await this.audit.log({
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "Artist",
      aggregateId: artistId,
      action: "social.connection.checked",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: { results: checks.map((row) => ({ provider: row.provider, ok: row.ok })) }
    });
    return { checks };
  }

  private async checkOne(provider: string, encrypted: unknown, status: string): Promise<{ provider: string; ok: boolean; detail: string }> {
    if (status !== "active") return { provider, ok: false, detail: "This connection is not active." };
    const blob = encrypted && typeof encrypted === "object" ? (encrypted as { blob?: string }).blob : null;
    if (!blob || !this.secretBox.configured()) {
      return { provider, ok: false, detail: "The saved connection cannot be read. Reconnect before a live post." };
    }
    const secrets = this.secretBox.decryptJson<{ pageAccessToken?: string; accessToken?: string }>(blob);
    const token = provider === "meta" ? secrets.pageAccessToken : secrets.accessToken;
    if (!token) return { provider, ok: false, detail: "No token is saved for this connection. Reconnect before a live post." };
    const url = provider === "meta"
      ? "https://graph.facebook.com/v23.0/me?fields=id,name"
      : "https://www.googleapis.com/youtube/v3/channels?part=id&mine=true";
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) return { provider, ok: false, detail: "The network did not accept this connection. Reconnect before a live post." };
      return { provider, ok: true, detail: provider === "meta" ? "Facebook accepted this Page token." : "YouTube accepted this channel token." };
    } catch {
      return { provider, ok: false, detail: "The connection check timed out. Nothing was posted." };
    }
  }

  private async requireSelection(artistId: string, selectionId: string, operatorId: string) {
    const selection = await this.prisma.client.socialPageSelection.findFirst({
      where: { id: selectionId, artistId, operatorId }
    });
    if (!selection) throw new NotFoundException("That Page list was not found.");
    if (selection.consumedAt) throw new ConflictException("That Page list was already used. Nothing was saved.");
    if (selection.expiresAt.getTime() <= Date.now()) throw new ConflictException("That Page list expired. Connect Facebook again.");
    return selection;
  }

  private readSelection(payload: string): { scopes: string[]; userAccessToken?: string; pages: MetaPageCandidate[] } {
    if (!this.secretBox.configured()) throw new BadRequestException("StoryBoard cannot read the saved Page list.");
    const stored = this.secretBox.decryptJson<{ scopes?: string[]; userAccessToken?: string; pages?: MetaPageCandidate[] }>(payload);
    return {
      scopes: stored.scopes ?? [],
      ...(typeof stored.userAccessToken === "string" ? { userAccessToken: stored.userAccessToken } : {}),
      pages: stored.pages ?? []
    };
  }
}
