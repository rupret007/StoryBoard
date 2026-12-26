import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import {
  bandInstantDay,
  bandTimeZone,
  buildMetricoolHandoff,
  HandoffInputError,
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
  type MetricoolHandoffResult,
  type SocialAdapterMode
} from "@storyboard/shared";
import { csvTable } from "../common/csv";
import type { Prisma } from "../generated/prisma/client";
import { AuditSeverity } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { SecretBox } from "../integrations/crypto/secret-box";
import { IntegrationCredentialsService } from "../integrations/integration-credentials.service";
import { PrismaService } from "../prisma/prisma.service";
import { socialAdapterMode } from "./social-credentials";
import { SocialExecutionService } from "./social-execution.service";
import { SocialMediaService } from "./social-media.service";
import { parseSocialPostPayload } from "./social-post-payload";
import { assertSocialOwner } from "./social-owner";
import { ownsPostRelations } from "./social-post-ownership";
import { META_CONNECTION_PROVIDER, SOCIAL_POST_ACTION_TYPE } from "./social.constants";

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

const exportPostSelect = {
  id: true, voiceKey: true, approvalRequestId: true,
  approval: { select: {
    id: true, artistId: true, actionType: true, sourceKey: true, approvedAt: true, approvedSnapshot: true
  } },
  event: { select: { artistId: true } },
  mediaAsset: { select: {
    id: true, artistId: true, kind: true, filename: true, publicUrl: true, storageKey: true, updatedAt: true
  } },
  targets: {
    orderBy: [{ platform: "asc" }, { id: "asc" }],
    select: {
      id: true, platform: true, enabled: true, caption: true, title: true, tags: true,
      account: { select: { artistId: true, externalAccountId: true } }
    }
  }
} satisfies Prisma.SocialPostSelect;

function reviewedHandoff(post: Prisma.SocialPostGetPayload<{ select: typeof exportPostSelect }>): boolean {
  const approval = post.approval;
  const snapshot = approval?.approvedSnapshot;
  if (!approval || approval.id !== post.approvalRequestId || approval.actionType !== SOCIAL_POST_ACTION_TYPE ||
      approval.sourceKey !== "social_post:" + post.id || !snapshot || typeof snapshot !== "object" ||
      Array.isArray(snapshot) || !("payload" in snapshot)) return false;
  let reviewed;
  try {
    reviewed = parseSocialPostPayload(snapshot.payload);
  } catch {
    return false;
  }
  const media = post.mediaAsset;
  if (media ? reviewed.mediaBinding?.id !== media.id || reviewed.mediaBinding.version !== media.updatedAt.getTime() ||
      reviewed.mediaBinding.storageKey !== media.storageKey || reviewed.mediaKind !== media.kind ||
      (!media.storageKey && media.publicUrl !== reviewed.mediaUrl) : reviewed.mediaBinding || reviewed.mediaUrl || reviewed.mediaKind) return false;
  return reviewed.postId === post.id && reviewed.voiceKey === post.voiceKey &&
    reviewed.targets.length === post.targets.length &&
    new Set(reviewed.targets.map(item => item.targetId)).size === reviewed.targets.length &&
    reviewed.targets.every(item => post.targets.some(row =>
      row.id === item.targetId && row.platform === item.platform && row.enabled === item.enabled &&
      row.caption === item.caption && (row.title ?? undefined) === item.title &&
      JSON.stringify(row.tags) === JSON.stringify(item.tags ?? []) &&
      row.account?.externalAccountId === item.accountExternalId));
}

@Injectable()
export class SocialBandService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly secretBox: SecretBox,
    private readonly execution: SocialExecutionService,
    private readonly media: SocialMediaService,
    private readonly credentials: IntegrationCredentialsService
  ) {}

  async exportMonth(artistId: string, month: string) {
    const settings = await this.prisma.client.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    const zone = bandTimeZone(settings?.timezone);
    // Pad both UTC edges by a day, then use the actual local date for membership.
    // This also handles zones where a clock change skips or repeats midnight.
    const start = new Date(`${month}-01T00:00:00Z`);
    const end = new Date(start);
    end.setUTCMonth(end.getUTCMonth() + 1, 2);
    start.setUTCDate(0);
    const posts = await this.prisma.client.socialPost.findMany({
      where: {
        artistId, status: { not: "cancelled" },
        approval: {
          artistId, actionType: SOCIAL_POST_ACTION_TYPE, status: { in: ["approved", "executed"] },
          approvedAt: { gte: start, lt: end }
        }
      },
      select: exportPostSelect,
      orderBy: [{ approval: { approvedAt: "asc" } }, { id: "asc" }]
    });
    const rows = posts.flatMap(post => {
      const day = bandInstantDay(post.approval?.approvedAt, zone);
      if (!day?.startsWith(month + "-") || !ownsPostRelations(artistId, post) || !reviewedHandoff(post)) return [];
      const media = post.mediaAsset;
      let filename: string | null = null;
      if (media?.kind === "photo") {
        // A pasted URL's stored filename can include query parameters.
        filename = media.storageKey ? media.filename : new URL(media.publicUrl).pathname.split("/").pop() ?? null;
      }
      return post.targets.filter(target => target.enabled).map(target => [day, target.platform, target.caption, filename]);
    });
    return csvTable(["Date", "Platform", "Caption", "Image name"], rows);
  }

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
    if (!reviewedHandoff(post)) {
      throw new BadRequestException("Review this post again before copying it. Nothing was scheduled.");
    }
    const publicationAt = request.publicationAt ? new Date(request.publicationAt) : new Date(Date.now() + 60 * 60 * 1000);
    if (Number.isNaN(publicationAt.getTime()) || publicationAt.getTime() <= Date.now()) {
      throw new BadRequestException("Pick a future time for the Metricool handoff. Nothing was scheduled.");
    }
    const mediaUrls = post.mediaAsset
      ? [post.mediaAsset.storageKey ? this.media.hostedUrl(post.mediaAsset.id) : post.mediaAsset.publicUrl]
      : [];
    let handoff: MetricoolHandoffResult;
    try {
      handoff = buildMetricoolHandoff({
        blogId: metricool.blogId,
        publicationAt,
        timeZone: request.timeZone ?? "America/Chicago",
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
    } catch (failure) {
      // Only display actionable handoff errors. Adapter and schema details stay private.
      throw new BadRequestException(
        failure instanceof HandoffInputError ? `${failure.message} Nothing was scheduled.` : "The Metricool handoff was not created. Nothing was scheduled."
      );
    }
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
        compatible: handoff.compatible,
        platforms: handoff.bundles.map((row) => row.network.toLowerCase()),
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
          healthStatus: null, healthCheckedAt: null, healthDetail: null,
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
    const { checks } = await this.credentials.checkBand(artistId, {
      providers: ["meta", "youtube_publish", "tiktok"],
      actor
    });
    const results: Array<{ provider: string; ok: boolean; status?: string; detail: string }> = [...checks];
    if (!results.length) {
      results.push({ provider: "meta", ok: false, detail: "No Facebook, YouTube, or TikTok connection is saved for this band." });
    }
    await this.audit.log({
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "Artist",
      aggregateId: artistId,
      action: "social.connection.checked",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: { results: results.map((row) => ({ provider: row.provider, ok: row.ok })) }
    });
    return { checks: results };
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
    if (!this.secretBox.configured()) throw new BadRequestException("BandDuder cannot read the saved Page list.");
    const stored = this.secretBox.decryptJson<{ scopes?: string[]; userAccessToken?: string; pages?: MetaPageCandidate[] }>(payload);
    return {
      scopes: stored.scopes ?? [],
      ...(typeof stored.userAccessToken === "string" ? { userAccessToken: stored.userAccessToken } : {}),
      pages: stored.pages ?? []
    };
  }
}
