import { ownsPostRelations } from "./social-post-ownership";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  effectiveSocialPublishMode,
  hasYouTubeManageScope,
  preserveSocialTargetPostId,
  projectSocialReceiptOutcome,
  readYouTubeReceipt,
  readYouTubeRelease,
  resolveYouTubeRelease,
  sameYouTubeRelease,
  shouldSendSocialTarget,
  shouldSkipSocialTargetSend,
  socialYouTubeCheckSchema,
  storedAdapterMode,
  youtubeReceiptStatus,
  type SocialAdapterMode,
  type SocialPlatform,
  type SocialPostBatchPayload,
  type SocialVoiceKey,
  type YouTubeReceipt
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { ApprovalStatus, AuditSeverity, type SocialPostStatus, type SocialTargetStatus } from "../generated/prisma/enums";
import { AuditService } from "../audit/audit.service";
import { SecretBox } from "../integrations/crypto/secret-box";
import { PrismaService } from "../prisma/prisma.service";
import { buildSocialAdapterRegistry, type SocialAdapterRegistry, type SocialPlatformAdapter } from "./social-adapters";
import {
  socialAdapterMode,
  boundSocialSecrets,
  type SocialCredentialEnv,
  type SocialStoredSecrets
} from "./social-credentials";
import { parseSocialPostPayload } from "./social-post-payload";
import { sendSocialTarget, type SocialPublisherPort, type SocialTargetSendResult } from "./social-publisher";
import {
  reconciledReleaseMatches,
  safeYouTubeMessage,
  storedYouTubeStatus,
  YOUTUBE_MESSAGES,
  youtubeSourceState,
  youtubeUploadSnippet,
  type YouTubeMessageCode,
  type YouTubeReleaseInput
} from "./youtube-video";
import { socialReviewFingerprint, recordedSocialReviewFingerprint, reviewedAccountMode, validateYouTubeBatch } from "./social-review";
import { assertSocialOwner } from "./social-owner";
import { mediaDigest, verifiedMedia, socialMediaAbsolutePath, socialMediaRoot } from "./social-media.store";
import { assertIntegrationsNotPaused } from "../common/band-kill-switches";

type BatchTarget = SocialPostBatchPayload["targets"][number];

const SEND_LEASE_MS = 60 * 60 * 1000;
const FINAL_TARGET_STATUSES = new Set(["posted", "simulated", "private_upload", "draft_only", "unknown", "processing", "failed", "refused"]);

function settledPostStatus(statuses: string[]): SocialPostStatus {
  return statuses.every((status) => status === "posted") ? "posted" :
    statuses.every((status) => status === "simulated") ? "simulated" :
    statuses.every((status) => status === "private_upload") ? "private_upload" :
    statuses.every((status) => status === "draft_only") ? "draft_only" :
    statuses.some((status) => status === "unknown") ? "unknown" :
    statuses.some((status) => status === "processing") ? "processing" :
    statuses.every((status) => status === "failed") ? "failed" : "partial";
}

/** A cross-linked log from a different post cannot prove ownership of an upload. */
function hasSourceProvenance(row: {
  postId: string;
  post: { id: string; approvalRequestId: string | null };
  sendLogs: ReadonlyArray<{ postId: string; approvalRequestId: string }>;
}) {
  const log = row.sendLogs[0];
  return Boolean(log && row.postId === row.post.id && log.postId === row.post.id &&
    row.post.approvalRequestId && log.approvalRequestId === row.post.approvalRequestId);
}

/** Receipt fields the browser needs. The description and fingerprint stay with the reuse list. */
function presentReceipt(receipt: YouTubeReceipt) {
  const { state, checkedAt, publishAt, publishedAt, processing, madeForKids, title, restrictions, watchPage, approvalMismatch } = receipt;
  return { state, checkedAt, publishAt: publishAt ?? null, publishedAt: publishedAt ?? null,
    processing, madeForKids, title, restrictions, watchPage, approvalMismatch: approvalMismatch === true };
}

function duplicateKey(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2002");
}

@Injectable()
export class SocialExecutionService implements SocialPublisherPort {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly secretBox: SecretBox
  ) {}

  mediaDigest(key: string) {
    return mediaDigest(socialMediaAbsolutePath(socialMediaRoot(this.config.get<string>("SOCIAL_MEDIA_DIR")), key));
  }

  env(): SocialCredentialEnv {
    return {
      SOCIAL_ADAPTER: this.config.get<string>("SOCIAL_ADAPTER"),
      SOCIAL_ENABLED_PLATFORMS: this.config.get<string>("SOCIAL_ENABLED_PLATFORMS"),
      API_URL: this.config.get<string>("API_URL"),
      YOUTUBE_CLIENT_ID: this.config.get<string>("YOUTUBE_CLIENT_ID"),
      YOUTUBE_CLIENT_SECRET: this.config.get<string>("YOUTUBE_CLIENT_SECRET"),
      TIKTOK_CLIENT_KEY: this.config.get<string>("TIKTOK_CLIENT_KEY"),
      TIKTOK_CLIENT_SECRET: this.config.get<string>("TIKTOK_CLIENT_SECRET"),
      META_APP_ID: this.config.get<string>("META_APP_ID"),
      META_APP_SECRET: this.config.get<string>("META_APP_SECRET"),
      GOOGLE_CLIENT_ID: this.config.get<string>("GOOGLE_CLIENT_ID"),
      GOOGLE_CLIENT_SECRET: this.config.get<string>("GOOGLE_CLIENT_SECRET")
    };
  }

  adapters(): SocialAdapterRegistry {
    return buildSocialAdapterRegistry({ mode: socialAdapterMode(this.env()) });
  }

  async getPost(artistId: string, postId: string) {
    const post = await this.requirePost(artistId, postId);
    const artists = this.prisma.client.artist;
    const artist = artists?.findUnique
      ? await artists.findUnique({ where: { id: artistId }, select: { name: true, slug: true, socialAdapterMode: true } })
      : artists?.findUniqueOrThrow
        ? await artists.findUniqueOrThrow({ where: { id: artistId } })
        : null;
    const mode = artist
      ? effectiveSocialPublishMode({
          globalMode: socialAdapterMode(this.env()),
          bandMode: storedAdapterMode(artist.socialAdapterMode) ?? "mock",
          slug: artist.slug,
          name: artist.name
        })
      : socialAdapterMode(this.env());
    return this.presentPost(post, mode);
  }

  async requirePost(artistId: string, postId: string) {
    const post = await this.prisma.client.socialPost.findFirst({
      where: { id: postId, artistId },
      include: {
        targets: { include: { account: true } },
        mediaAsset: true,
        approval: true,
        event: { select: { artistId: true } },
        sendLogs: { where: { artistId }, orderBy: { attemptedAt: "desc" }, take: 40 }
      }
    });
    if (!post || !ownsPostRelations(artistId, post)) {
      throw new NotFoundException("Social post not found");
    }
    return post;
  }

  presentPost(post: {
    metricoolPostId?: string | null;
    id: string;
    note: string;
    voiceKey: SocialVoiceKey;
    status: string;
    captionSource?: string | null;
    captionNotice?: string | null;
    approvalRequestId: string | null;
    createdAt: Date;
    mediaAsset: { id: string; publicUrl: string; kind: string; filename: string; storageKey?: string | null } | null;
    approval?: {
      id: string;
      revision?: number;
      status: string;
      approvedAt: Date | null;
      approvedBy: string | null;
      actionType: string;
      executionAttemptedAt?: Date | null;
      payload?: unknown;
    } | null;
    targets: Array<{
      id: string;
      platform: SocialPlatform;
      enabled: boolean;
      caption: string;
      title: string | null;
      tags: string[];
      captionVariants?: unknown;
      selectedVariantIndex?: number;
      includeFacebookEvent: boolean;
      facebookEventName: string | null;
      facebookEventStartsAt?: Date | null;
      facebookEventPlace?: string | null;
      account?: { externalAccountId: string; accountLabel: string; voiceKey: string; adapterMode?: unknown; status?: string } | null;
      status: string;
      externalPostId: string | null;
      externalPostUrl: string | null;
      isDraftOnly: boolean;
      lastError: string | null;
      youtubeRelease?: unknown;
      youtubeReceipt?: unknown;
    }>;
    sendLogs: Array<{
      id: string;
      targetId?: string | null;
      requestSummary?: unknown;
      platform: SocialPlatform;
      outcome: string;
      externalPostId: string | null;
      errorMessage: string | null;
      attemptedAt: Date;
      adapterMode: string;
    }>;
  }, adapterMode?: SocialAdapterMode) {
    const projectedLogOutcome = (log: typeof post.sendLogs[number]) => projectSocialReceiptOutcome(log);
    const cancelled = post.approval?.status === "rejected" || post.approval?.status === "expired";
    const unresolvedAttempt = post.status === "unknown" ||
      (["posting", "approved", "pending_approval"].includes(post.status) && (post.approval?.status === "failed" ||
        Boolean(post.approval?.status === "approved" && post.approval.executionAttemptedAt &&
          Date.now() - post.approval.executionAttemptedAt.getTime() >= 60 * 60 * 1000)));
    const unattemptedNeedsReview = unresolvedAttempt ||
      ["failed", "executed"].includes(post.approval?.status ?? "") ||
      ["failed", "partial", "posted", "simulated", "private_upload", "processing", "draft_only"].includes(post.status);
    const targets = post.targets.map((target) => {
      const log = post.sendLogs.find((row) => row.targetId === target.id || (!row.targetId && row.platform === target.platform));
      const outcome = log ? projectedLogOutcome(log) : null;
      const hasAttemptEvidence = Boolean(log || target.externalPostId || target.externalPostUrl);
      // What YouTube reported on the last read outranks the request that was made.
      const receipt = log?.adapterMode === "real" ? readYouTubeReceipt(target) : null;
      const status = receipt ? youtubeReceiptStatus(receipt) : ["posted", "draft_only"].includes(target.status)
        ? outcome === "sent" ? "posted" : outcome === "simulated" || outcome === "private_upload" ||
          outcome === "processing" || outcome === "draft_only" ? outcome : "unknown"
        : cancelled && ["draft", "pending", "skipped"].includes(target.status)
          ? hasAttemptEvidence ? "unknown" : "cancelled"
        : target.status === "sending" && unresolvedAttempt ? "unknown"
        : target.enabled && ["draft", "pending"].includes(target.status)
          ? hasAttemptEvidence ? "unknown" : unattemptedNeedsReview ? "not_attempted"
            : post.approval?.status === "approved" ? "approved" : target.status
          : target.status;
      return { ...target, status, receipt };
    });
    // The ID itself is a usable URL for unlisted videos. Do not expose it
    // through an alternate field when the watch link is deliberately withheld.
    const hideVideoLink = (target: typeof targets[number]) =>
      target.platform === "youtube" && target.status !== "posted";
    const enabledStatuses = targets.filter((target) => target.enabled).map((target) => target.status);
    let status = cancelled && ["draft", "pending_approval", "approved"].includes(post.status)
      ? "cancelled" : unresolvedAttempt ? "unknown" : post.status;
    const readBack = targets.some((target) => target.enabled && target.receipt);
    const uniform = new Set(enabledStatuses).size === 1 ? enabledStatuses[0]! : null;
    if (readBack && uniform) {
      status = uniform;
    } else if (["posted", "partial"].includes(status) || readBack) {
      status = !enabledStatuses.length ? "failed" : enabledStatuses.every((value) => value === "posted") ? "posted" :
        enabledStatuses.every((value) => value === "simulated") ? "simulated" :
        enabledStatuses.every((value) => value === "private_upload") ? "private_upload" :
        enabledStatuses.every((value) => value === "draft_only") ? "draft_only" :
        enabledStatuses.some((value) => value === "unknown") ? "unknown" :
        enabledStatuses.some((value) => value === "processing") ? "processing" : "partial";
    }
    return {
      id: post.id,
      metricoolPostId: post.metricoolPostId ?? null,
      reviewFingerprint: (post.approval?.status === "pending" || post.approval?.status === "proposed"
        ? null : recordedSocialReviewFingerprint(post.approval?.payload)) ?? socialReviewFingerprint(post, adapterMode ?? socialAdapterMode(this.env())),
      note: post.note,
      voiceKey: post.voiceKey,
      status,
      captionSource: post.captionSource === "llm" ? "llm" : "template",
      captionNotice: post.captionNotice ?? null,
      approvalRequestId: post.approvalRequestId,
      createdAt: post.createdAt,
      media: post.mediaAsset ? {
        kind: post.mediaAsset.kind, filename: post.mediaAsset.filename,
        publicUrl: post.mediaAsset.storageKey ? `/social/media/${encodeURIComponent(post.mediaAsset.id)}/file` : post.mediaAsset.publicUrl
      } : null,
      targets: targets.map((target) => ({
        id: target.id, platform: target.platform, enabled: target.enabled,
        accountAdapterMode: reviewedAccountMode(adapterMode ?? socialAdapterMode(this.env()), target.account),
        accountLabel: target.account?.accountLabel ?? null, accountExternalId: target.account?.externalAccountId ?? null,
        caption: target.caption, title: target.title, tags: target.tags,
        includeFacebookEvent: target.includeFacebookEvent, facebookEventName: target.facebookEventName,
        status: target.status, externalPostId: hideVideoLink(target) ? null : target.externalPostId,
        externalPostUrl: hideVideoLink(target) ? null : target.externalPostUrl,
        isDraftOnly: target.isDraftOnly, lastError: target.lastError ? safeYouTubeMessage(target.lastError) ??
          "This platform needs review. Check its recorded outcome before preparing another approval." : null,
        ...(target.platform === "youtube" ? {
          youtubeRelease: readYouTubeRelease(target.youtubeRelease),
          youtube: target.receipt ? presentReceipt(target.receipt) : null
        } : {}),
        captionVariants: Array.isArray(target.captionVariants) ? target.captionVariants : [],
        selectedVariantIndex: target.selectedVariantIndex ?? 0
      })),
      sendLogs: post.sendLogs.map((log) => ({
        id: log.id, platform: log.platform, outcome: projectedLogOutcome(log),
        externalPostId: log.platform === "youtube" && !targets.some((target) =>
          target.id === log.targetId && target.status === "posted" && target.externalPostId === log.externalPostId)
          ? null : log.externalPostId, errorMessage: log.errorMessage ? safeYouTubeMessage(log.errorMessage) ??
          "The platform outcome was not confirmed. Review the recorded status and check the platform." : null,
        attemptedAt: log.attemptedAt, adapterMode: log.adapterMode
      })),
      approval: post.approval
        ? {
            id: post.approval.id,
            revision: post.approval.revision,
            status: post.approval.status,
            approvedAt: post.approval.approvedAt,
            executionAttemptedAt: post.approval.executionAttemptedAt ?? null,
            approvedBy: post.approval.approvedBy,
            actionType: post.approval.actionType
          }
        : null
    };
  }

  async executeApproved(
    artistId: string,
    approvalId: string,
    actor: { label: string; operatorId?: string | null },
    claimed: import("../generated/prisma/client").ApprovalRequest
  ) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    await assertIntegrationsNotPaused(this.prisma, artistId);
    const approval = claimed;
    if (!approval || approval.id !== approvalId || approval.artistId !== artistId) throw new NotFoundException("Approval not found");
    if (approval.status !== ApprovalStatus.approved || !approval.approvedAt ||
        !approval.executionAttemptedAt || approval.actionType !== "social_post_batch") {
      throw new BadRequestException("Nothing posts without an explicit claimed owner approval.");
    }
    const ownerDecision = await this.prisma.client.auditEvent.findFirst({ where: {
      artistId, aggregateType: "ApprovalRequest", aggregateId: approvalId,
      action: "approval.approved", actorOperatorId: { not: null },
      metadata: { path: ["ownerApproved"], equals: true }
    } });
    if (!ownerDecision) throw new BadRequestException("This approval has no verified owner decision.");
    const snapshot = approval.approvedSnapshot;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || !("payload" in snapshot))
      throw new BadRequestException("Review this post again before publishing.");
    const payload = parseSocialPostPayload(snapshot.payload);
    const artistForMode = await this.prisma.client.artist.findUniqueOrThrow({
      where: { id: artistId },
      select: { name: true, slug: true, socialAdapterMode: true }
    });
    const globalMode = socialAdapterMode(this.env());
    const bandMode = effectiveSocialPublishMode({
      globalMode,
      bandMode: storedAdapterMode(artistForMode.socialAdapterMode) ?? "mock",
      slug: artistForMode.slug,
      name: artistForMode.name
    });
    if (payload.adapterMode !== bandMode) {
      throw new BadRequestException("Posting mode changed after review. Nothing was sent.");
    }
    const post = await this.requirePost(artistId, payload.postId);
    const enabled = payload.targets.filter((row) => row.enabled);
    validateYouTubeBatch(enabled);
    const audit = ownerDecision.metadata;
    if (enabled.some((target) => target.platform === "youtube") && audit && typeof audit === "object" &&
        !Array.isArray(audit) && (audit.automated === true || audit.approvalBasis === "standing_rule")) {
      throw new BadRequestException("YouTube needs an explicit owner review before upload or release.");
    }
    const media = payload.mediaBinding;
    if ((!media && (post.mediaAsset || payload.mediaUrl || payload.mediaKind)) || (media?.storageKey && !media.sha256))
      throw new BadRequestException("Review the media again before publishing.");
    if (media && (media.id !== post.mediaAsset?.id || media.version !== post.mediaAsset.updatedAt.getTime() ||
        media.byteSize !== post.mediaAsset.byteSize || media.mediaType !== post.mediaAsset.mimeType ||
        media.storageKey !== post.mediaAsset.storageKey)) {
      throw new BadRequestException("The media changed after review. Nothing was sent.");
    }
    if (post.approvalRequestId !== approvalId || approval.sourceKey !== `social_post:${post.id}` ||
        post.voiceKey !== payload.voiceKey || !enabled.length || enabled.some((target) => target.includeFacebookEvent) ||
        new Set(payload.targets.map((row) => row.targetId)).size !== payload.targets.length ||
        payload.targets.length !== post.targets.length ||
        payload.targets.some((target) => !post.targets.some((row) =>
          row.id === target.targetId && row.platform === target.platform && row.enabled === target.enabled &&
          row.caption === target.caption && (row.title ?? undefined) === target.title &&
          JSON.stringify(row.tags) === JSON.stringify(target.tags ?? []) &&
          sameYouTubeRelease(row.youtubeRelease, target.youtubeRelease) &&
          row.includeFacebookEvent === (target.includeFacebookEvent ?? false) &&
          (row.facebookEventName ?? undefined) === target.facebookEventName &&
          row.facebookEventStartsAt?.toISOString() === target.facebookEventStartsAt &&
          (row.facebookEventPlace ?? undefined) === target.facebookEventPlace)) ||
        (post.mediaAsset?.storageKey ? payload.mediaUrl !== undefined : post.mediaAsset?.publicUrl !== payload.mediaUrl) ||
        post.mediaAsset?.kind !== payload.mediaKind) {
      throw new BadRequestException("The approved snapshot does not match this drop. Nothing was sent.");
    }
    const verifyDestination = (target: BatchTarget, account: typeof post.targets[number]["account"], mode: SocialAdapterMode) => {
      if (!account || account.artistId !== artistId || account.platform !== target.platform ||
          account.status !== "active" || account.externalAccountId !== target.accountExternalId ||
          account.voiceKey !== target.accountVoiceKey || account.accountLabel !== target.accountLabel) {
        throw new BadRequestException("The approved account is unavailable or changed. Nothing was sent.");
      }
      // Historical snapshots only recorded the band mode. Never infer live authorization from it.
      if (reviewedAccountMode(mode, account) !== (target.accountAdapterMode ?? "mock")) {
        throw new BadRequestException("Account posting mode changed or needs a fresh review. Nothing was sent.");
      }
    };
    for (const target of enabled) {
      const row = post.targets.find((item) => item.id === target.targetId)!;
      verifyDestination(target, row.account, bandMode);
    }
    const artist = await this.prisma.client.artist.findUniqueOrThrow({ where: { id: artistId } });
    const adapters = this.adapters();
    // The approval claim protects normal execution; this second durable claim also
    // protects direct service calls and never reopens after a lost response.
    const claim = await this.prisma.client.socialPost.updateMany({
      where: { id: post.id, artistId, approvalRequestId: approvalId,
        status: { in: ["pending_approval", "approved"] } }, data: { status: "posting" }
    });
    if (claim.count !== 1) throw new BadRequestException("This drop already has a posting attempt. Check its recorded outcome.");
    const results = [];
    let upload: Awaited<ReturnType<typeof verifiedMedia>> | undefined;
    try {
      if (media?.storageKey) upload = await verifiedMedia(socialMediaAbsolutePath(
        socialMediaRoot(this.config.get<string>("SOCIAL_MEDIA_DIR")), media.storageKey), media);
      for (const target of enabled) {
        const row = post.targets.find((item) => item.id === target.targetId)!;
        if (!shouldSendSocialTarget({
          enabled: true,
          existingExternalPostId: row.externalPostId,
          status: row.status
        }) || shouldSkipSocialTargetSend(row)) {
          throw new BadRequestException("A target already has a posting attempt.");
        }
      }
      for (const target of enabled) {
        const row = post.targets.find((item) => item.id === target.targetId)!;
        const targetMode = effectiveSocialPublishMode({
          globalMode,
          bandMode: storedAdapterMode(artist.socialAdapterMode) ?? "mock",
          accountMode: storedAdapterMode(row.account?.adapterMode) ?? "mock",
          slug: artist.slug,
          name: artist.name
        });
        if (targetMode !== (target.accountAdapterMode ?? "mock")) {
          throw new BadRequestException("Account posting mode changed. Review this drop again.");
        }
        const adapter = this.adapterFor(adapters, target.platform, targetMode);
        const secrets = adapter.mode === "real"
          ? await this.secretsFor(artistId, target.platform, target.accountExternalId ?? "") : null;
        const release = target.platform === "youtube"
          ? await this.prepareYouTubeRelease(artistId, target, adapter.mode) : null;
        let blocked = release && "code" in release ? release.code : null;
        const sourceTargetId = release && "input" in release && release.input.source
          ? target.youtubeRelease?.sourceTargetId : undefined;
        const beginAttempt = (claimSource?: string) => this.prisma.client.$transaction(async (tx) => {
          // Media verification and earlier destinations can be slow. Recheck
          // the tenant, channel and effective mode when claiming this send.
          const fresh = await tx.socialPostTarget.findUnique({
            where: { id: row.id, postId: post.id }, select: { account: true }
          });
          const band = await tx.artist.findUniqueOrThrow({
            where: { id: artistId }, select: { socialAdapterMode: true, name: true, slug: true }
          });
          verifyDestination(target, fresh?.account ?? null, effectiveSocialPublishMode({
            globalMode: socialAdapterMode(this.env()), bandMode: storedAdapterMode(band.socialAdapterMode) ?? "mock",
            slug: band.slug, name: band.name
          }));
          if (claimSource) {
            // A readback and a new release of this upload must serialize on
            // the source row. Never hold the lock across provider calls.
            await this.lockYouTubeTarget(tx, artistId, claimSource);
            const current = await this.youtubeSource(tx, artistId, claimSource);
            if (!current || current.channelId !== target.accountExternalId ||
                current.video.videoId !== target.youtubeSourceVideoId ||
                current.video.metadataHash !== target.youtubeMetadataHash ||
                current.video.madeForKids !== target.youtubeMadeForKids) {
              blocked = "source_unavailable";
              claimSource = undefined;
            }
          }
          const claimed = await tx.socialPostTarget.updateMany({
            where: { id: row.id, postId: post.id, accountId: row.accountId, status: { in: ["draft", "pending"] }, externalPostId: null },
            // The unique source claim stops two approvals from changing one upload.
            data: { status: "sending", ...(claimSource ? { youtubeSourceTargetId: claimSource } : {}) }
          });
          if (claimed.count !== 1) throw new BadRequestException("A target already has a posting attempt.");
          return tx.socialSendLog.create({ data: {
            artistId, postId: post.id, targetId: row.id, approvalRequestId: approvalId,
            platform: target.platform, accountExternalId: target.accountExternalId ?? null,
            voiceKey: post.voiceKey, outcome: "unknown", requestSummary: { platform: target.platform },
            durationMs: 0, adapterMode: adapter.mode,
            errorMessage: "Posting attempt started; its outcome is not yet confirmed."
          } });
        });
        let attempt: Awaited<ReturnType<typeof beginAttempt>>;
        try {
          attempt = await beginAttempt(sourceTargetId);
        } catch (error) {
          if (!sourceTargetId || !duplicateKey(error)) throw error;
          blocked = "source_unavailable";
          attempt = await beginAttempt();
        }
        const sent: SocialTargetSendResult = blocked ? {
          targetId: row.id, platform: target.platform, posted: false, isDraftOnly: false,
          errorMessage: YOUTUBE_MESSAGES[blocked],
          log: { artistId, postId: post.id, targetId: row.id, approvalRequestId: approvalId, platform: target.platform,
            accountExternalId: target.accountExternalId ?? null, voiceKey: post.voiceKey, outcome: "failed",
            requestSummary: { platform: "youtube", step: blocked, providerCalled: false },
            errorMessage: YOUTUBE_MESSAGES[blocked], durationMs: 0, adapterMode: adapter.mode }
        } : await sendSocialTarget({
          youtube: release && "input" in release ? release.input : undefined,
          artistId, artistName: artist.name, artistVoice: post.voiceKey,
          approval: { id: approval.id, status: approval.status, approvedAt: approval.approvedAt, actionType: approval.actionType },
          payload, target, mediaUrl: payload.mediaUrl, mediaPath: upload?.file,
          mediaByteSize: media?.byteSize, mediaMimeType: media?.mediaType, mediaKind: payload.mediaKind,
          adapter, accessToken: secrets?.pageAccessToken ?? secrets?.accessToken,
          refreshToken: secrets?.refreshToken,
          clientId: this.env().YOUTUBE_CLIENT_ID ?? this.env().GOOGLE_CLIENT_ID,
          clientSecret: this.env().YOUTUBE_CLIENT_SECRET ?? this.env().GOOGLE_CLIENT_SECRET,
          instagramBusinessId: target.platform === "instagram" ? target.accountExternalId : undefined
        });
        const status: SocialTargetStatus = sent.posted ? "posted" :
          sent.deliveryState === "simulated" || sent.deliveryState === "private_upload" ||
          sent.deliveryState === "processing" || sent.deliveryState === "draft_only" || sent.deliveryState === "unknown"
            ? sent.deliveryState : sent.log.outcome.startsWith("refused") ? "refused" : "failed";
        let externalPostId: string | null = null;
        let externalPostUrl: string | null = null;
        await this.prisma.client.$transaction(async (tx) => {
          const liveTarget = await tx.socialPostTarget.findUnique({
            where: { id: row.id },
            select: { externalPostId: true, externalPostUrl: true }
          });
          externalPostId = preserveSocialTargetPostId(
            liveTarget?.externalPostId ?? row.externalPostId,
            sent.externalPostId ?? null
          );
          externalPostUrl = preserveSocialTargetPostId(
            liveTarget?.externalPostUrl ?? row.externalPostUrl,
            sent.externalPostUrl ?? null
          );
          await tx.socialSendLog.update({ where: { id: attempt.id }, data: {
            outcome: sent.log.outcome, requestSummary: sent.log.requestSummary as object,
            responseCode: sent.log.responseCode ?? null, externalPostId,
            errorMessage: sent.errorMessage ?? null, durationMs: sent.log.durationMs
          } });
          // A late provider response cannot replace a newer owner reconciliation.
          await tx.socialPostTarget.update({ where: { id: row.id, postId: post.id, status: "sending" }, data: {
            status, externalPostId, externalPostUrl,
            isDraftOnly: sent.isDraftOnly, lastError: sent.errorMessage ?? null,
            ...(sent.youtube ? { youtubeReceipt: sent.youtube as object } : {}),
            // A definite refusal changed nothing, so the prior upload can be reviewed again.
            ...(sourceTargetId && !externalPostId && (status === "failed" || status === "refused")
              ? { youtubeSourceTargetId: null } : {})
          } });
          await tx.auditEvent.create({ data: {
            artistId, severity: status === "failed" || status === "unknown" ? AuditSeverity.warning : AuditSeverity.info,
            aggregateType: "SocialSendLog", aggregateId: attempt.id, action: "social.send.logged",
            actorLabel: actor.label, actorOperatorId: actor.operatorId ?? null,
            // A video ID is also its link. Keep non-public release IDs out of the audit log.
            metadata: { platform: target.platform, outcome: sent.log.outcome,
              externalPostId: target.platform === "youtube" && status !== "posted" ? null : externalPostId,
              ...(target.youtubeRelease ? { youtubeVisibility: target.youtubeRelease.visibility,
                youtubePublishAt: target.youtubePublishAt ?? null, youtubeState: sent.youtube?.state ?? null } : {}) }
          } });
        });
        results.push({ ...sent, externalPostId, externalPostUrl });
      }
    } catch {
      await this.prisma.client.socialPost.updateMany({ where: { id: post.id, artistId, status: "posting" }, data: { status: "unknown" } });
      throw new BadRequestException("Posting stopped. Check recorded platform outcomes before preparing any new approval.");
    } finally {
      await upload?.dispose();
    }
    const statuses = results.map((row) => row.posted ? "posted" : row.deliveryState ?? "failed");
    // A public YouTube video that is still processing was accepted as approved. It is not counted as live.
    const complete = results.every((row, index) => ["posted", "simulated", "private_upload", "draft_only"].includes(statuses[index]!) ||
      (row.youtube?.state === "processing" && statuses[index] === "processing"));
    await this.prisma.client.socialPost.updateMany({ where: { id: post.id, artistId, status: "posting" }, data: { status: settledPostStatus(statuses) } });
    return {
      post: await this.getPost(artistId, post.id),
      executionResult: { at: new Date().toISOString(), socialMode: socialAdapterMode(this.env()),
        results: results.map((row) => ({ platform: row.platform, posted: row.posted,
          deliveryState: row.deliveryState ?? "unknown", isDraftOnly: row.isDraftOnly,
          externalPostId: row.platform === "youtube" && !row.posted ? null : row.externalPostId ?? null,
          externalPostUrl: row.platform === "youtube" && !row.posted ? null : row.externalPostUrl ?? null,
          ...(row.youtube ? { youtubeState: row.youtube.state, youtubePublishAt: row.youtube.publishAt ?? null,
            youtubeCheckedAt: row.youtube.checkedAt, youtubeApprovalMismatch: row.youtube.approvalMismatch === true } : {}),
          error: row.errorMessage ?? null })) },
      approvalStatus: (complete ? "executed" : "failed") as "executed" | "failed"
    };
  }

  previewApproved(payload: unknown) {
    const parsed = parseSocialPostPayload(payload);
    return {
      wouldPublish: parsed.targets.filter((row) => row.enabled).map((row) => ({
        platform: row.platform,
        account: row.accountLabel, accountAdapterMode: row.accountAdapterMode ?? "mock",
        includeFacebookEvent: row.includeFacebookEvent,
        ...(row.youtubeRelease ? { youtubeRelease: row.youtubeRelease, youtubePublishAt: row.youtubePublishAt ?? null } : {})
      })),
      socialMode: socialAdapterMode(this.env())
    };
  }

  /** Prior live uploads by this band that a new approval may release without another upload. */
  async youtubeUploads(artistId: string) {
    const rows = await this.prisma.client.socialPostTarget.findMany({
      where: { platform: "youtube", status: "private_upload", externalPostId: { not: null },
        post: { artistId }, account: { artistId, platform: "youtube", status: "active" } },
      include: { post: { select: { id: true, artistId: true, approvalRequestId: true } }, account: true,
        sendLogs: { where: { artistId }, orderBy: { attemptedAt: "desc" }, take: 1 } },
      orderBy: { createdAt: "desc" }, take: 50
    });
    const claims = rows.length ? await this.prisma.client.socialPostTarget.findMany({
      where: { post: { artistId }, youtubeSourceTargetId: { in: rows.map((row) => row.id) } }, select: { youtubeSourceTargetId: true }
    }) : [];
    const claimed = new Set(claims.map((row) => row.youtubeSourceTargetId));
    return { uploads: rows.flatMap((row) => {
      if (!hasSourceProvenance(row) || readYouTubeReceipt(row)?.approvalMismatch) return [];
      const state = youtubeSourceState(row, artistId, claimed.has(row.id));
      if (state === "ineligible") return [];
      const receipt = state === "eligible" ? readYouTubeReceipt(row) : null;
      return [{
        targetId: row.id, postId: row.post.id, needsCheck: !receipt,
        channel: row.account!.accountLabel, channelId: row.account!.externalAccountId,
        title: receipt?.title ?? row.title ?? Array.from(row.caption).slice(0, 100).join(""),
        caption: receipt?.description ?? row.caption, tags: receipt?.tags ?? row.tags,
        madeForKids: receipt?.madeForKids ?? null, metadataHash: receipt?.metadataHash ?? null,
        uploadedAt: receipt?.publishedAt ?? row.sendLogs[0]!.attemptedAt.toISOString(),
        checkedAt: receipt?.checkedAt ?? null, restrictions: receipt?.restrictions ?? []
      }];
    }) };
  }

  /** One reusable upload, re-proved inside the caller's transaction or execution. */
  async youtubeSource(client: Pick<Prisma.TransactionClient, "socialPostTarget">, artistId: string, targetId: string) {
    const row = await client.socialPostTarget.findFirst({
      where: { id: targetId, platform: "youtube", post: { artistId }, account: { artistId, platform: "youtube", status: "active" } },
      include: { post: { select: { id: true, artistId: true, approvalRequestId: true } }, account: true,
        sendLogs: { where: { artistId }, orderBy: { attemptedAt: "desc" }, take: 1 } }
    });
    if (!row || !hasSourceProvenance(row) || readYouTubeReceipt(row)?.approvalMismatch) return null;
    const claim = await client.socialPostTarget.findFirst({ where: { post: { artistId }, youtubeSourceTargetId: targetId }, select: { id: true } });
    if (youtubeSourceState(row, artistId, Boolean(claim)) !== "eligible") return null;
    const receipt = readYouTubeReceipt(row);
    if (!receipt?.metadataHash || !receipt.publishedAt || receipt.madeForKids === null) return null;
    return { channelId: row.account!.externalAccountId, title: receipt.title, caption: receipt.description, tags: receipt.tags,
      video: { videoId: receipt.videoId, metadataHash: receipt.metadataHash,
        madeForKids: receipt.madeForKids, publishedAt: receipt.publishedAt } };
  }

  async youtubeCanManage(client: Pick<Prisma.TransactionClient, "integrationConnection">, artistId: string) {
    const connection = await client.integrationConnection.findUnique({
      where: { artistId_provider: { artistId, provider: "youtube_publish" } }
    });
    return connection?.status === "active" && hasYouTubeManageScope(connection.scopes);
  }

  private async lockYouTubeTarget(tx: Prisma.TransactionClient, artistId: string, targetId: string) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT t.id FROM "SocialPostTarget" t
      JOIN "SocialPost" p ON p.id = t."postId"
      WHERE t.id = ${targetId} AND p."artistId" = ${artistId} AND t.platform = 'youtube'
      FOR UPDATE OF t`;
    if (!rows.length) throw new ConflictException(YOUTUBE_MESSAGES.source_unavailable);
  }

  private async assertCurrentYouTubeTarget(client: Pick<Prisma.TransactionClient, "socialPostTarget">,
    artistId: string, targetId: string) {
    const claim = await client.socialPostTarget.findFirst({
      where: { post: { artistId }, youtubeSourceTargetId: targetId }, select: { id: true }
    });
    if (claim) throw new ConflictException("A newer release uses this upload. Open that release to check YouTube.");
  }

  /** Rechecks the clock, permission and prior upload just before any provider request. */
  private async prepareYouTubeRelease(artistId: string, target: BatchTarget, mode: SocialAdapterMode): Promise<
    { input: YouTubeReleaseInput } | { code: YouTubeMessageCode }
  > {
    let publishAt: string | undefined;
    try {
      const resolved = resolveYouTubeRelease(target.youtubeRelease);
      publishAt = "publishAt" in resolved ? resolved.publishAt : undefined;
    } catch {
      return { code: "expired" };
    }
    const release: NonNullable<BatchTarget["youtubeRelease"]> = target.youtubeRelease ?? { visibility: "private" };
    if (publishAt !== target.youtubePublishAt) return { code: "stale_review" };
    const input: YouTubeReleaseInput = { visibility: release.visibility, publishAt };
    if (mode === "real" && !await this.youtubeCanManage(this.prisma.client, artistId)) return { code: "reconnect" };
    if (!release.sourceTargetId) return { input };
    if (mode !== "real") return { code: "source_unavailable" };
    const source = await this.youtubeSource(this.prisma.client, artistId, release.sourceTargetId);
    if (!source || source.channelId !== target.accountExternalId || source.video.videoId !== target.youtubeSourceVideoId) {
      return { code: "source_unavailable" };
    }
    if (source.video.metadataHash !== target.youtubeMetadataHash || source.video.madeForKids !== target.youtubeMadeForKids) {
      return { code: "drifted" };
    }
    return { input: { ...input, source: source.video } };
  }

  /**
   * Owner-only read of one saved YouTube result. It records what YouTube says and
   * never uploads, changes or resends a video.
   */
  async checkYouTube(artistId: string, postId: string, raw: unknown, actor: { label: string; operatorId: string }) {
    await assertSocialOwner(this.prisma.client, artistId, actor.operatorId);
    await assertIntegrationsNotPaused(this.prisma, artistId);
    const { targetId } = socialYouTubeCheckSchema.parse(raw);
    const post = await this.requirePost(artistId, postId);
    const target = post.targets.find((row) => row.id === targetId && row.platform === "youtube");
    if (!target?.account) throw new NotFoundException("Social post not found");
    const log = post.sendLogs.find((row) => row.targetId === target.id);
    if (!log || log.adapterMode !== "real" || log.platform !== "youtube") {
      throw new BadRequestException("This YouTube result was simulated or never sent. There is nothing to check.");
    }
    if (target.status === "sending" && Date.now() - log.attemptedAt.getTime() < SEND_LEASE_MS) {
      throw new ConflictException("This YouTube request may still be running. Check again later. Nothing was sent.");
    }
    if (target.account.artistId !== artistId || target.account.platform !== "youtube" || target.account.status !== "active" ||
        !log.accountExternalId || log.accountExternalId !== target.account.externalAccountId) {
      throw new BadRequestException(YOUTUBE_MESSAGES.channel_mismatch);
    }
    if (log.artistId !== artistId || log.postId !== post.id || log.approvalRequestId !== post.approvalRequestId ||
        post.approval?.id !== log.approvalRequestId || post.approval.actionType !== "social_post_batch" ||
        post.approval.sourceKey !== "social_post:" + post.id || !target.enabled) {
      throw new BadRequestException(YOUTUBE_MESSAGES.stale_review);
    }
    const approved = this.approvedYouTubeTarget(post.approval.approvedSnapshot, post.id, target.id);
    if ((!approved && post.approval.approvedSnapshot != null) ||
        !sameYouTubeRelease(approved?.youtubeRelease, target.youtubeRelease) ||
        (approved && (!approved.enabled || approved.platform !== "youtube" ||
          approved.accountExternalId !== log.accountExternalId || approved.accountAdapterMode === "mock")) ||
        (approved?.youtubeRelease?.sourceTargetId ?? null) !== (target.youtubeSourceTargetId ?? null)) {
      throw new BadRequestException(YOUTUBE_MESSAGES.stale_review);
    }
    const artist = await this.prisma.client.artist.findUniqueOrThrow({
      where: { id: artistId }, select: { name: true, slug: true, socialAdapterMode: true }
    });
    const mode = effectiveSocialPublishMode({
      globalMode: socialAdapterMode(this.env()), bandMode: storedAdapterMode(artist.socialAdapterMode) ?? "mock",
      accountMode: storedAdapterMode(target.account.adapterMode) ?? "mock", slug: artist.slug, name: artist.name
    });
    const adapter = this.adapterFor(this.adapters(), "youtube", mode);
    if (adapter.mode !== "real" || !adapter.inspectYouTube) {
      throw new BadRequestException("Turn on live publishing before checking YouTube. Nothing was sent.");
    }
    // A failed attempt with no video ID made nothing to look for.
    if (!target.externalPostId && !log.externalPostId && !["unknown", "sending"].includes(target.status)) {
      throw new BadRequestException("No YouTube video was recorded for this attempt. There is nothing to check.");
    }
    const release = approved?.youtubeRelease;
    // A lost visibility change always refers to its source video. Never guess another one.
    const source = target.youtubeSourceTargetId ? await this.prisma.client.socialPostTarget.findFirst({
      where: { id: target.youtubeSourceTargetId, platform: "youtube", post: { artistId },
        account: { artistId, platform: "youtube", externalAccountId: log.accountExternalId } },
      select: { platform: true, externalPostId: true, youtubeReceipt: true }
    }) : null;
    if (target.youtubeSourceTargetId && (!source?.externalPostId || source.externalPostId !== approved?.youtubeSourceVideoId)) {
      throw new BadRequestException(YOUTUBE_MESSAGES.source_unavailable);
    }
    const videoId = log.externalPostId ?? source?.externalPostId ?? undefined;
    if (!videoId) throw new BadRequestException(YOUTUBE_MESSAGES.upload_unverified);
    if ((target.externalPostId && target.externalPostId !== videoId) ||
        (source?.externalPostId && source.externalPostId !== videoId)) {
      throw new BadRequestException(YOUTUBE_MESSAGES.unconfirmed);
    }
    const prior = readYouTubeReceipt(target) ?? (source ? readYouTubeReceipt(source) : null);
    if (prior && (prior.matched || prior.channelId !== log.accountExternalId)) {
      throw new BadRequestException(YOUTUBE_MESSAGES.unconfirmed);
    }
    await this.assertCurrentYouTubeTarget(this.prisma.client, artistId, target.id);
    if (!await this.youtubeCanManage(this.prisma.client, artistId)) throw new BadRequestException(YOUTUBE_MESSAGES.reconnect);
    const secrets = await this.secretsFor(artistId, "youtube", log.accountExternalId);
    const env = this.env();
    const inspected = await adapter.inspectYouTube({
      account: { externalAccountId: log.accountExternalId, label: target.account.accountLabel,
        accessToken: secrets.accessToken, refreshToken: secrets.refreshToken,
        clientId: env.YOUTUBE_CLIENT_ID ?? env.GOOGLE_CLIENT_ID,
        clientSecret: env.YOUTUBE_CLIENT_SECRET ?? env.GOOGLE_CLIENT_SECRET },
      videoId,
      prior: prior?.publishedAt ? { publishedAt: prior.publishedAt, neverPublished: prior.neverPublished } : undefined,
      window: { from: log.attemptedAt.getTime() - 5 * 60_000,
        to: log.attemptedAt.getTime() + (log.durationMs || SEND_LEASE_MS) + 15 * 60_000 },
      upload: { caption: target.caption, title: target.title ?? undefined, tags: target.tags }
    });
    if (!inspected.ok) throw new BadRequestException(YOUTUBE_MESSAGES[inspected.code]);
    // A title/time match can refer to another upload, including a comparison copy.
    // Only the exact provider ID recorded for this attempt or its approved source counts.
    const observed = inspected.receipt;
    if (observed.matched || observed.videoId !== videoId || observed.channelId !== log.accountExternalId) {
      throw new BadRequestException(YOUTUBE_MESSAGES.unconfirmed);
    }
    // A second read must apply the same metadata checks as the original
    // provider read. Otherwise a retry could turn a known mismatch into success.
    const upload = approved && !release?.sourceTargetId ? youtubeUploadSnippet(approved) : null;
    const detailsMatch = upload
      ? observed.madeForKids === false && observed.title === upload.title &&
        observed.description === upload.description && JSON.stringify(observed.tags) === JSON.stringify(upload.tags)
      : !approved || (approved.youtubeMetadataHash === observed.metadataHash &&
        approved.youtubeMadeForKids === observed.madeForKids);
    const matches = detailsMatch && reconciledReleaseMatches({
      visibility: release?.visibility ?? "private", publishAt: approved?.youtubePublishAt
    }, observed);
    // Retain provider evidence even when it contradicts approval. A premature
    // public video is not a successful schedule, and an uncertain write can
    // still land after a private read. Neither result permits another release.
    const mismatch = !matches && observed.state !== "failed" && observed.state !== "missing";
    const receipt: YouTubeReceipt = { ...observed, approvalMismatch: mismatch };
    const status = mismatch ? "unknown" : storedYouTubeStatus(receipt);
    const lastError = receipt.state === "failed" ? YOUTUBE_MESSAGES.processing_failed
      : receipt.state === "missing" ? YOUTUBE_MESSAGES.source_missing : matches ? null : YOUTUBE_MESSAGES.not_applied;
    await this.prisma.client.$transaction(async (tx) => {
      await assertSocialOwner(tx, artistId, actor.operatorId);
      await this.lockYouTubeTarget(tx, artistId, target.id);
      await this.assertCurrentYouTubeTarget(tx, artistId, target.id);
      const saved = await tx.socialPostTarget.updateMany({
        // Both scheduled and private map to private_upload. Status alone cannot
        // detect another read that finished during our provider round trip.
        where: { id: target.id, postId: post.id, accountId: target.accountId, updatedAt: target.updatedAt,
          status: target.status, externalPostId: target.externalPostId },
        data: { status, externalPostId: receipt.videoId, youtubeReceipt: receipt as object, lastError,
          isDraftOnly: !mismatch && receipt.state !== "public",
          externalPostUrl: mismatch || receipt.state === "unlisted" || receipt.state === "missing" ? null
            : `https://www.youtube.com/watch?v=${encodeURIComponent(receipt.videoId)}` }
      });
      if (saved.count !== 1) throw new ConflictException("This result changed while YouTube was being checked. Refresh and check again.");
      const current = await tx.socialPost.findFirst({
        where: { id: post.id, artistId, approvalRequestId: log.approvalRequestId },
        select: { targets: { select: { enabled: true, status: true } } }
      });
      if (!current) throw new ConflictException(YOUTUBE_MESSAGES.stale_review);
      const siblings = current.targets.filter((row) => row.enabled).map((row) => row.status);
      if (siblings.length && siblings.every((value) => FINAL_TARGET_STATUSES.has(value))) {
        await tx.socialPost.update({ where: { id: post.id, artistId }, data: { status: settledPostStatus(siblings) } });
      }
      await tx.auditEvent.create({ data: {
        artistId, severity: matches ? AuditSeverity.info : AuditSeverity.warning,
        aggregateType: "SocialPostTarget", aggregateId: target.id, action: "social.youtube.checked",
        actorLabel: actor.label, actorOperatorId: actor.operatorId,
        metadata: { state: receipt.state, publishAt: receipt.publishAt ?? null, matchesApproval: matches,
          restrictions: receipt.restrictions, watchPage: receipt.watchPage, publishes: false }
      } });
    });
    return this.getPost(artistId, post.id);
  }

  private approvedYouTubeTarget(snapshot: unknown, postId: string, targetId: string): BatchTarget | undefined {
    if (!snapshot || typeof snapshot !== "object" || !("payload" in snapshot)) return undefined;
    try {
      const payload = parseSocialPostPayload(snapshot.payload);
      return payload.postId === postId && payload.adapterMode === "real"
        ? payload.targets.find((row) => row.targetId === targetId) : undefined;
    } catch {
      return undefined;
    }
  }

  private adapterFor(
    registry: SocialAdapterRegistry,
    platform: SocialPlatform,
    mode: SocialAdapterMode
  ): SocialPlatformAdapter {
    const current = registry[platform];
    if (current.mode === mode) return current;
    return buildSocialAdapterRegistry({ mode })[platform];
  }

  private async secretsFor(artistId: string, platform: SocialPlatform, approvedAccountId: string): Promise<SocialStoredSecrets> {
    const provider = platform === "youtube" ? "youtube_publish" : platform === "tiktok" ? "tiktok" : "meta";
    const connection = await this.prisma.client.integrationConnection.findUnique({
      where: { artistId_provider: { artistId, provider } }
    });
    const blob = connection?.encryptedSecrets && typeof connection.encryptedSecrets === "object"
      ? (connection.encryptedSecrets as { blob?: string }).blob : null;
    if (!connection || connection.status !== "active" || !blob || !this.secretBox.configured()) {
      throw new BadRequestException("Reconnect this band's social account before approving a new drop.");
    }
    const stored = this.secretBox.decryptJson<SocialStoredSecrets>(blob);
    const bound = boundSocialSecrets(platform, approvedAccountId, stored);
    if (!bound) {
      throw new BadRequestException("The connected account differs from the approved destination.");
    }
    return bound;
  }
}
