import { ownsPostRelations } from "./social-post-ownership";
import { bindApproval } from "../approvals/approval-content-hash";
import { ApprovalDecisionService } from "../approvals/approval-decision.service";
import { sha256 } from "../approvals/approval-content-hash";
import { BadRequestException, ConflictException, Injectable, Optional } from "@nestjs/common";
import {
  AUTOMATION_APPROVER_LABEL,
  automationChannelLevel,
  effectiveSocialPublishMode,
  parseEnabledSocialPlatforms,
  readMetricoolBandRecord,
  resolveBandSocialVoice,
  resolveRecordedSocialShow,
  resolveYouTubeRelease,
  readYouTubeRelease,
  sameYouTubeRelease,
  youtubeReleaseNeedsOwner,
  SOCIAL_SHOW_NOT_RECORDED,
  socialApproveAndPostBlockReason,
  socialApproveAndPostSchema,
  socialSaveDraftSchema,
  socialDropInputSchema,
  storedAdapterMode,
  isDemoBand,
  type SocialAdapterMode,
  type SocialDropInput,
  type SocialPlatform,
  type SocialPostBatchPayload,
  type SocialVoiceKey
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { ApprovalStatus, AuditSeverity } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { AuditService } from "../audit/audit.service";
import { AutomationService, lockAutomationArtist } from "../automation/automation.service";
import { PrismaService } from "../prisma/prisma.service";
import { connectReadiness, socialAdapterMode } from "./social-credentials";
import { socialReviewFingerprint, recordedSocialReviewFingerprint, reviewedAccountMode, validateYouTubeBatch } from "./social-review";
import { assertSocialOwner } from "./social-owner";
import { SOCIAL_POST_ACTION_TYPE } from "./social.constants";
import { SocialCaptionService } from "./social-caption.service";
import { SocialExecutionService } from "./social-execution.service";
import { YOUTUBE_MESSAGES } from "./youtube-video";

/** Server-derived evidence bound into the approval. None of it comes from the browser. */
type YouTubeEvidence = Pick<SocialPostBatchPayload["targets"][number],
  "youtubePublishAt" | "youtubeSourceVideoId" | "youtubeMetadataHash" | "youtubeMadeForKids">;

type BandModeSource = { slug?: string | null; name?: string | null; socialAdapterMode?: unknown };

function publishModeFor(artist: BandModeSource, globalMode: SocialAdapterMode): SocialAdapterMode {
  return effectiveSocialPublishMode({
    globalMode,
    bandMode: storedAdapterMode(artist.socialAdapterMode) ?? "mock",
    slug: artist.slug ?? null,
    name: artist.name ?? null
  });
}

/** An Auto claim counts against the daily limit before any account has a delivery result. */
export function socialApprovalReceipt(mode: SocialAdapterMode,
  targets: ReadonlyArray<{ platform: string; account: { adapterMode: unknown } | null }>) {
  const platforms = targets.map(target => target.platform);
  // mode already includes the server, band and demo restrictions. Execution also requires account opt-in.
  const live = mode === "real" ? targets.filter(target => storedAdapterMode(target.account?.adapterMode) === "real").length : 0;
  const adapterMode = !live ? "mock" : live === targets.length ? "real" : "mixed";
  return {
    platforms, adapterMode,
    summary: `Approved by the Auto rule for ${platforms.join(", ")}.` + (adapterMode === "mixed" ? " Some accounts are simulated." : "")
  };
}

function parseOptionalDate(value?: string | null): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

@Injectable()
export class SocialService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly execution: SocialExecutionService,
    private readonly captions: SocialCaptionService,
    @Optional() private readonly automation?: AutomationService
  ) {}

  /**
   * Controlled Automation for one ready post. Only Auto within rules, outside Pause
   * all, quiet hours, and the daily cap, approves the post on the owner's standing
   * rule and runs it through the normal approval executor. The approval row claim and
   * the executor's one-shot execution claim keep retries from posting twice.
   */
  async publishIfAutoAllowed(artistId: string, postId: string, now = new Date()) {
    if (!this.automation) return { postId, decision: "require_approval" as const, reason: "approve_first", executed: false };
    const automation = this.automation;
    const claim = await this.prisma.client.$transaction(async (tx) => {
      await lockAutomationArtist(tx, artistId);
      const post = await tx.socialPost.findFirst({
        where: { id: postId, artistId },
        include: { targets: { include: { account: true } }, mediaAsset: true, approval: true }
      });
      if (!post?.approval || !ownsPostRelations(artistId, post) || post.approval.actionType !== SOCIAL_POST_ACTION_TYPE ||
        post.approval.sourceKey !== `social_post:${post.id}`) {
        return { decision: "require_approval" as const, reason: "no_approval_record" };
      }
      if (post.status !== "pending_approval" || post.approval.executionAttemptedAt ||
        (post.approval.status !== ApprovalStatus.pending && post.approval.status !== ApprovalStatus.proposed)) {
        return { decision: "require_approval" as const, reason: "already_reviewed" };
      }
      if (post.approval.revision > 1) return { decision: "require_approval" as const, reason: "human_edit" };
      const enabled = post.targets.filter((target) => target.enabled);
      // Auto runs as soon as a draft is created, before the owner can choose a
      // prior upload or a date. Hold the whole batch until that choice is made.
      if (enabled.some((target) => target.platform === "youtube" || youtubeReleaseNeedsOwner(target.youtubeRelease))) {
        return { decision: "require_approval" as const, reason: "youtube_release_review" };
      }
      const decision = await automation.decide(artistId, "social_posts", {
        isUnclearIntent: !enabled.length || enabled.some((target) => !target.caption.trim())
      }, now, enabled.map(target => ({
        text: target.caption,
        metadata: { inboundText: [post.note, target.title, ...target.tags, target.facebookEventName].join("\n") }
      })), tx);
      if (decision.decision !== "auto_execute") {
        await automation.recordHeld(tx, artistId, "social_posts", decision, { postId, summary: `Held a post for review (${decision.reason.replaceAll("_", " ")}).` });
        return { decision: decision.decision, reason: decision.reason };
      }
      try {
        await assertSocialOwner(tx, artistId, decision.ruleOwnerId);
      } catch {
        await automation.recordHeld(tx, artistId, "social_posts", decision, { postId, summary: "Held a post: the owner who set Auto is no longer an owner." });
        return { decision: "require_approval" as const, reason: "rule_owner_missing" };
      }
      const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true, slug: true, socialAdapterMode: true } });
      const mode = publishModeFor(artist, socialAdapterMode(this.execution.env()));
      const reviewFingerprint = socialReviewFingerprint(post, mode);
      const payload = { ...await this.payloadFromPost(post, post.voiceKey, mode), reviewFingerprint };
      const binding = await ApprovalDecisionService.approveSocial(tx, post.approval, payload,
        { id: decision.ruleOwnerId!, email: AUTOMATION_APPROVER_LABEL }, "automation", now);
      if (!binding) return { decision: "require_approval" as const, reason: "already_reviewed" };
      const { revision, contentHash } = binding;
      for (const target of post.targets) {
        await tx.socialPostTarget.update({ where: { id: target.id }, data: { status: target.enabled ? "pending" : "skipped" } });
      }
      await tx.socialPost.update({ where: { id: post.id }, data: { status: "approved" } });
      await this.audit.log({
        artistId, severity: AuditSeverity.info, aggregateType: "ApprovalRequest", aggregateId: post.approval.id,
        action: "approval.approved", actorLabel: AUTOMATION_APPROVER_LABEL, actorOperatorId: decision.ruleOwnerId,
        // The owner who set Auto within rules approved this class of post in advance.
        metadata: { actionType: SOCIAL_POST_ACTION_TYPE, ownerApproved: true, automated: true, approvalBasis: "standing_rule",
          level: automationChannelLevel(decision.settings, "social_posts") }
      }, tx);
      // Recorded in the locked claim so the daily cap counts this post even if delivery is slow.
      await automation.recordAuto(tx, artistId, "social_posts", {
        ...decision.score, postId, approvalId: post.approval.id, todayAutoCount: decision.todayAutoCount + 1,
        ...socialApprovalReceipt(mode, enabled)
      }, decision.ruleOwnerId);
      return { decision: "auto_execute" as const, reason: decision.reason, approvalId: post.approval.id, revision, contentHash, ruleOwnerId: decision.ruleOwnerId };
    });
    if (!("approvalId" in claim) || !claim.contentHash || !claim.revision) return { postId, ...claim, executed: false };
    try {
      await this.approvals.executeApproved(artistId, claim.approvalId, AUTOMATION_APPROVER_LABEL, { actorOperatorId: claim.ruleOwnerId!, expectedRevision: claim.revision, contentHash: claim.contentHash, idempotencyKey: sha256(claim.approvalId + claim.contentHash) });
    } catch (error) {
      const current = await this.execution.requirePost(artistId, postId);
      // A competing run already claimed execution. Its persisted result stands.
      if (!current.approval?.executionAttemptedAt) throw error;
    }
    return { postId, decision: claim.decision, reason: claim.reason, executed: true };
  }

  /** Runs every ready post for this band through the automation dial, oldest first. */
  async processScheduledAutoPosts(artistId: string, now = new Date()) {
    const results: Awaited<ReturnType<SocialService["publishIfAutoAllowed"]>>[] = [];
    if (!this.automation) return { checked: 0, executed: 0, results };
    const { settings } = await this.automation.settings(artistId);
    if (settings.pausedAll || settings.socialPostsLevel !== "AUTO_WITHIN_RULES") return { checked: 0, executed: 0, results };
    const ready = await this.prisma.client.socialPost.findMany({
      where: { artistId, status: "pending_approval",
        approval: { status: { in: [ApprovalStatus.pending, ApprovalStatus.proposed] }, executionAttemptedAt: null } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 50, select: { id: true }
    });
    for (const { id } of ready) {
      const result = await this.publishIfAutoAllowed(artistId, id, now);
      results.push(result);
      if (["daily_cap_reached", "quiet_hours", "automation_paused", "approve_first", "draft_only", "rule_owner_missing"].includes(result.reason)) break;
    }
    return { checked: results.length, executed: results.filter((row) => row.executed).length, results };
  }

  async workspace(artistId: string, canManage: boolean) {
    const artist = await this.prisma.client.artist.findUniqueOrThrow({ where: { id: artistId } });
    const env = this.execution.env();
    const globalMode = socialAdapterMode(env);
    const [posts, accounts, connections, events, voiceProfile] = await Promise.all([
      this.prisma.client.socialPost.findMany({
        where: { artistId },
        include: {
          targets: { include: { account: true } },
          mediaAsset: true,
          approval: true,
          event: { select: { artistId: true } },
          sendLogs: { where: { artistId }, orderBy: { attemptedAt: "desc" }, take: 20 }
        },
        orderBy: { createdAt: "desc" },
        take: 20
      }),
      this.prisma.client.socialAccount.findMany({ where: { artistId } }),
      this.prisma.client.integrationConnection.findMany({
        where: {
          artistId,
          provider: { in: ["meta", "youtube_publish", "tiktok"] }
        }
      }),
      this.prisma.client.bandEvent.findMany({
        where: { artistId, status: { in: ["draft", "hold", "confirmed"] } },
        orderBy: { startsAt: "asc" },
        take: 12,
        select: {
          id: true,
          title: true,
          startsAt: true,
          locationName: true,
          timezone: true
        }
      }),
      this.prisma.client.socialVoiceProfile.findUnique({ where: { artistId } })
    ]);
    const voice = resolveBandSocialVoice({ bandName: artist.name, saved: voiceProfile });
    const voiceKey = voice.voiceKey;
    return {
      artist: { id: artist.id, name: artist.name },
      canManage,
      voiceKey,
      voiceLabel: voiceKey === "unknown" ? "Neutral voice" : `${artist.name} voice`,
      voice,
      adapterMode: publishModeFor(artist, globalMode),
      globalAdapterMode: globalMode,
      bandAdapterMode: storedAdapterMode(artist.socialAdapterMode) ?? "mock",
      demoLocked: isDemoBand(artist),
      enabledPlatforms: parseEnabledSocialPlatforms(env.SOCIAL_ENABLED_PLATFORMS),
      metricool: readMetricoolBandRecord(artist.socialMetadata),
      connect: connectReadiness(env),
      accounts: accounts.map((account) => ({
        platform: account.platform,
        accountLabel: account.accountLabel,
        externalAccountId: account.externalAccountId,
        voiceKey: account.voiceKey,
        status: account.status,
        handle: account.handle
      })),
      connections: connections.map((row) => ({
        provider: row.provider,
        status: row.status,
        accountLabel: row.accountLabel,
        scopes: row.scopes,
        healthStatus: row.healthStatus ?? null,
        healthCheckedAt: row.healthCheckedAt?.toISOString() ?? null
      })),
      events,
      posts: posts
        .filter((post) => ownsPostRelations(artistId, post))
        .map((post) => this.execution.presentPost(post, publishModeFor(artist, globalMode))),
      captionDrafting: this.captions.draftingStatus()
    };
  }

  async createDrop(
    artistId: string,
    raw: unknown,
    actor: { label: string; operatorId: string }
  ) {
    const input = socialDropInputSchema.parse(raw);
    const artist = await this.prisma.client.artist.findUniqueOrThrow({ where: { id: artistId } });
    const voiceRow = await this.prisma.client.socialVoiceProfile.findUnique({ where: { artistId } });
    const voice = resolveBandSocialVoice({ bandName: artist.name, saved: voiceRow });
    const accountVoice = voice.accountVoiceKey;
    const enabledPlatforms = parseEnabledSocialPlatforms(this.execution.env().SOCIAL_ENABLED_PLATFORMS);
    const uploaded = input.mediaAssetId
      ? await this.prisma.client.socialMediaAsset.findFirst({
          where: { id: input.mediaAssetId, artistId }
        })
      : null;
    if (input.mediaAssetId && (!uploaded || uploaded.uploadStatus !== "ready")) {
      throw new BadRequestException("Wait for the file upload to finish before drafting captions.");
    }
    const mediaKind =
      input.mediaKind ??
      uploaded?.kind ??
      (input.mediaUrl?.match(/\.(mp4|mov|webm)$/i) ? "video" : "photo");
    const show = await this.resolveShow(artistId, input);
    const extraFacts = Array.isArray(voiceRow?.confirmedFacts)
      ? voiceRow.confirmedFacts.filter((row): row is string => typeof row === "string")
      : [];
    const drafted = await this.captions.draft({
      artistId,
      voice: voice.voiceKey,
      note: input.note,
      mediaKind,
      show,
      extraFacts
    });
    const requested = (input.platforms ?? enabledPlatforms).filter((platform) =>
      enabledPlatforms.includes(platform as (typeof enabledPlatforms)[number])
    );
    const drafts = drafted.drafts.filter((draft) => requested.includes(draft.platform));
    if (!drafts.length) {
      throw new BadRequestException("Choose Facebook, Instagram, or YouTube. Nothing was drafted.");
    }
    const accounts = await this.prisma.client.socialAccount.findMany({ where: { artistId } });

    const created = await this.prisma.client.$transaction(async (tx) => {
      const mediaAsset = uploaded
        ? uploaded
        : input.mediaUrl
          ? await tx.socialMediaAsset.create({
              data: {
                artistId,
                filename: input.mediaUrl.split("/").pop() ?? "media",
                mimeType: mediaKind === "video" ? "video/mp4" : "image/jpeg",
                publicUrl: input.mediaUrl,
                kind: mediaKind,
                uploadStatus: "ready",
                receivedBytes: 0
              }
            })
          : null;
      const post = await tx.socialPost.create({
        data: {
          artistId,
          eventId: input.eventId ?? null,
          note: input.note,
          voiceKey: accountVoice,
          status: "pending_approval",
          captionSource: drafted.source,
          captionNotice: drafted.notice,
          mediaAssetId: mediaAsset?.id ?? null,
          createdByOperatorId: actor.operatorId
        }
      });
      for (const draft of drafts) {
        const account = accounts.find((row) => row.platform === draft.platform);
        await tx.socialPostTarget.create({
          data: {
            postId: post.id,
            accountId: account?.id ?? null,
            platform: draft.platform,
            enabled: true,
            caption: draft.caption,
            title: draft.title ?? null,
            tags: draft.tags,
            captionVariants: draft.variants,
            selectedVariantIndex: draft.selectedVariantIndex,
            mediaKind,
            includeFacebookEvent: false,
            facebookEventName: show?.name ?? null,
            facebookEventStartsAt: parseOptionalDate(show?.startsAt),
            facebookEventPlace: show?.place ?? null,
            status: "pending"
          }
        });
      }
      return post.id;
    });

    const loaded = await this.execution.requirePost(artistId, created);
    const approval = await this.approvals.create(artistId, {
      title: `Social post: ${input.note.slice(0, 80)}`,
      actionType: SOCIAL_POST_ACTION_TYPE,
      payload: await this.payloadFromPost(loaded, accountVoice, publishModeFor(artist, socialAdapterMode(this.execution.env()))),
      eventId: input.eventId ?? null,
      sourceKey: `social_post:${created}`,
      proposedBy: actor.label,
      status: ApprovalStatus.pending,
      actorOperatorId: actor.operatorId
    });
    await this.prisma.client.socialPost.update({
      where: { id: created },
      data: { approvalRequestId: approval.id }
    });
    if (this.automation) {
      try {
        await this.publishIfAutoAllowed(artistId, created);
      } catch {
        // The post stays in Approvals. A failed auto run never blocks the draft.
        await this.audit.log({
          artistId, severity: AuditSeverity.warning, aggregateType: "band_automation", aggregateId: artistId,
          action: "automation.held", actorLabel: "Duder (auto within rules)",
          metadata: { channel: "social_posts", postId: created, reason: "auto_run_failed", summary: "Auto post failed to start. The post is waiting in Approvals." }
        });
      }
    }
    await this.audit.log({
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "SocialPost",
      aggregateId: created,
      action: "social.drop.created",
      actorLabel: actor.label,
      actorOperatorId: actor.operatorId,
      metadata: { voiceKey: accountVoice, platforms: drafts.map((row) => row.platform), captionSource: drafted.source }
    });
    return this.execution.getPost(artistId, created);
  }

  async getPost(artistId: string, postId: string) {
    return this.execution.getPost(artistId, postId);
  }

  async youtubeUploads(artistId: string) {
    return this.execution.youtubeUploads(artistId);
  }

  async checkYouTube(artistId: string, postId: string, raw: unknown, actor: { label: string; operatorId: string }) {
    return this.execution.checkYouTube(artistId, postId, raw, actor);
  }

  /** Validates each release choice and derives what the approval must bind. */
  private async reviewYouTube(
    tx: Prisma.TransactionClient,
    artistId: string,
    targets: Array<{ id: string; platform: SocialPlatform; enabled: boolean; caption: string; title: string | null; tags: string[];
      youtubeRelease?: unknown; youtubeMetadataHash?: string | undefined;
      account: { externalAccountId: string; adapterMode: unknown } | null }>,
    media: { kind: string; storageKey: string | null; uploadStatus: string } | null,
    mode: SocialAdapterMode
  ): Promise<Map<string, YouTubeEvidence>> {
    validateYouTubeBatch(targets);
    const evidence = new Map<string, YouTubeEvidence>();
    for (const target of targets) {
      if (!target.enabled || target.platform !== "youtube") continue;
      const live = reviewedAccountMode(mode, target.account) === "real";
      // Even a private upload must verify the channel and read back its status.
      if (live && !await this.execution.youtubeCanManage(tx, artistId)) {
        throw new BadRequestException(YOUTUBE_MESSAGES.reconnect);
      }
      if (!target.youtubeRelease) continue;
      const release = readYouTubeRelease(target.youtubeRelease);
      if (!release) throw new BadRequestException("Choose how YouTube should release this video.");
      const bound: YouTubeEvidence = {};
      try {
        const resolved = resolveYouTubeRelease(release);
        if ("publishAt" in resolved) bound.youtubePublishAt = resolved.publishAt;
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : "Choose a future YouTube release time.");
      }
      if (release.sourceTargetId) {
        const source = live ? await this.execution.youtubeSource(tx, artistId, release.sourceTargetId) : null;
        if (!source || source.channelId !== target.account?.externalAccountId) {
          throw new BadRequestException(YOUTUBE_MESSAGES.source_unavailable);
        }
        // The owner must have seen this exact video. The fingerprint covers its details and audience.
        if (target.youtubeMetadataHash !== source.video.metadataHash) {
          throw new ConflictException("The existing video's details changed. Check it on YouTube and review it again.");
        }
        // A visibility change never edits the video, so the approval records YouTube's own details.
        target.title = source.title;
        target.caption = source.caption;
        target.tags = source.tags;
        bound.youtubeSourceVideoId = source.video.videoId;
        bound.youtubeMetadataHash = source.video.metadataHash;
        bound.youtubeMadeForKids = source.video.madeForKids;
      } else {
        if (release.visibility !== "private" &&
            (media?.kind !== "video" || !media.storageKey || media.uploadStatus !== "ready")) {
          throw new BadRequestException("Attach a finished video file, or choose an existing private upload, before releasing on YouTube.");
        }
        bound.youtubeMadeForKids = false;
      }
      evidence.set(target.id, bound);
    }
    return evidence;
  }

  async saveDraft(artistId: string, raw: unknown, actor: { label: string; operatorId: string }) {
    const parsed = socialSaveDraftSchema.safeParse(raw);
    if (!parsed.success) throw new BadRequestException("Check your draft and destinations.");
    const { postId, targets, expectedRevision, reviewFingerprint } = parsed.data;
    const stale = () => new ConflictException("This draft changed. Refresh and review it before saving.");
    await this.prisma.client.$transaction(async tx => {
      await assertSocialOwner(tx, artistId, actor.operatorId);
      const post = await tx.socialPost.findFirst({
        where: { id: postId, artistId },
        include: { targets: { include: { account: true } }, mediaAsset: true, approval: true,
          event: { select: { artistId: true } }, sendLogs: { select: { artistId: true }, take: 1 } }
      });
      if (!post?.approval || !ownsPostRelations(artistId, post) ||
          post.approval.actionType !== SOCIAL_POST_ACTION_TYPE ||
          post.approval.sourceKey !== `social_post:${postId}`) throw new BadRequestException("Unknown social draft.");
      const row = post.approval;
      if (row.status !== "pending" || row.revision !== expectedRevision || post.status !== "pending_approval" ||
          post.metricoolPostId || post.sendLogs.length || row.executionClaimId || row.executionAttemptedAt ||
          post.targets.some(t => t.externalPostId || !["draft", "pending", "skipped"].includes(t.status))) throw stale();
      const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId },
        select: { name: true, slug: true, socialAdapterMode: true } });
      const mode = publishModeFor(artist, socialAdapterMode(this.execution.env()));
      if (socialReviewFingerprint(post, mode) !== reviewFingerprint) throw stale();
      const edits = new Map(targets.map(t => [t.id, t]));
      if (edits.size !== targets.length || edits.size !== post.targets.length ||
          post.targets.some(t => !edits.has(t.id)) || !targets.some(t => t.enabled) ||
          targets.some(t => t.includeFacebookEvent || (t.enabled && !t.caption.trim()))) {
        throw new BadRequestException("Check each destination and its caption.");
      }
      const updated = post.targets.map(t => {
        const edit = edits.get(t.id)!;
        if (edit.enabled && youtubeReleaseNeedsOwner(t.youtubeRelease) && !edit.youtubeRelease) {
          throw new ConflictException("Review the saved YouTube choice before changing this draft.");
        }
        if (!edit.enabled && (edit.youtubeRelease || edit.youtubeMetadataHash)) {
          throw new BadRequestException("A disabled channel cannot carry a release choice.");
        }
        return { ...t, ...edit, title: edit.title ?? null, tags: edit.tags ?? [],
          youtubeRelease: edit.youtubeRelease ?? (t.youtubeRelease && !edit.enabled ? { visibility: "private" } : null),
          includeFacebookEvent: false, selectedVariantIndex: edit.selectedVariantIndex ?? 0 };
      });
      // Saving cannot execute. Bind the selected video and exact timing to the
      // pending review so switching tabs or reopening never changes the action.
      const evidence = updated.some(t => t.youtubeRelease)
        ? await this.reviewYouTube(tx, artistId, updated, post.mediaAsset, mode) : undefined;
      const payload = await this.payloadFromPost({ ...post, targets: updated }, post.voiceKey, mode, evidence);
      await ApprovalDecisionService.saveSocialEdit(tx, row, payload, { id: actor.operatorId, email: actor.label });
      for (const target of updated) {
        const changed = await tx.socialPostTarget.updateMany({
          where: { postId, id: target.id, externalPostId: null, status: target.status },
          data: { enabled: target.enabled, caption: target.caption, title: target.title, tags: target.tags,
            selectedVariantIndex: target.selectedVariantIndex, includeFacebookEvent: false,
            ...(target.youtubeRelease ? { youtubeRelease: target.youtubeRelease as object } : {}),
            status: target.enabled ? "pending" : "skipped" }
        });
        if (changed.count !== 1) throw stale();
      }
    });
    return this.execution.getPost(artistId, postId);
  }

  async approveAndPost(
    artistId: string,
    raw: unknown,
    actor: { label: string; operatorId: string }
  ) {
    const input = socialApproveAndPostSchema.parse(raw);
    const decision = await this.prisma.client.$transaction(async (tx) => {
      await assertSocialOwner(tx, artistId, actor.operatorId);
      const post = await tx.socialPost.findFirst({
        where: { id: input.postId, artistId },
        include: { targets: { include: { account: true } }, mediaAsset: true, approval: true }
      });
      if (!post?.approval || !ownsPostRelations(artistId, post) ||
          post.approval.actionType !== SOCIAL_POST_ACTION_TYPE ||
          post.approval.sourceKey !== `social_post:${post.id}`) {
        throw new BadRequestException("This drop has no matching approval record.");
      }
      if (post.approval.status === ApprovalStatus.pending || post.approval.status === ApprovalStatus.proposed) {
        const approveBlockReason = socialApproveAndPostBlockReason({
          postStatus: post.status,
          approvalStatus: post.approval.status
        });
        if (approveBlockReason) {
          throw new ConflictException(approveBlockReason);
        }
      }
      const artist = await tx.artist.findUniqueOrThrow({
        where: { id: artistId },
        select: { name: true, slug: true, socialAdapterMode: true }
      });
      const mode = publishModeFor(artist, socialAdapterMode(this.execution.env()));
      const reviewedFingerprint = post.approval.status === ApprovalStatus.pending || post.approval.status === ApprovalStatus.proposed
        ? socialReviewFingerprint(post, mode)
        : recordedSocialReviewFingerprint(post.approval.payload) ?? socialReviewFingerprint(post, mode);
      if (input.reviewFingerprint !== reviewedFingerprint) {
        throw new ConflictException("The draft, account, media, or posting mode changed. Reload and review before approving.");
      }
      if (input.targets?.some((target) => target.includeFacebookEvent)) {
        throw new BadRequestException("Facebook Event creation is unavailable. Approve a social post separately.");
      }
      const ids = input.targets?.map((target) => target.id) ?? [];
      if (new Set(ids).size !== ids.length || ids.some((id) => !post.targets.some((row) => row.id === id))) {
        throw new BadRequestException("Review targets must belong to this drop and cannot repeat.");
      }
      if (post.approval.status !== ApprovalStatus.pending && post.approval.status !== ApprovalStatus.proposed) {
        // Legacy rows upgraded by the migration have no hash until bound.
        await bindApproval(tx, post.approval);
        const { id: approvalId, revision, contentHash } = post.approval;
        if (post.approval.status === ApprovalStatus.approved && !post.approval.executionAttemptedAt) {
          const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "ApprovalRequest"
            WHERE id=${approvalId} AND "artistId"=${artistId} AND revision=${revision}
              AND "contentHash" IS NOT DISTINCT FROM ${contentHash} AND status='approved' FOR UPDATE`;
          if (!locked.length) throw new ConflictException("This draft changed since you opened it.");
        }
        return { approvalId, execute: false, revision, contentHash };
      }
      const targets = post.targets.map((target) => {
        const edit = input.targets?.find((row) => row.id === target.id);
        if ((edit?.enabled ?? target.enabled) && youtubeReleaseNeedsOwner(target.youtubeRelease) && !edit?.youtubeRelease) {
          throw new ConflictException("Review the YouTube release choice before approving this drop.");
        }
        return edit ? { ...target, ...edit, title: edit.title ?? null, tags: edit.tags ?? [],
          includeFacebookEvent: edit.includeFacebookEvent ?? false,
          selectedVariantIndex: edit.selectedVariantIndex ?? 0 } : target;
      });
      if (!targets.some((target) => target.enabled)) {
        throw new BadRequestException("Select at least one platform before approving.");
      }
      const youtube = await this.reviewYouTube(tx, artistId, targets, post.mediaAsset, mode);
      // Claim the decision before changing any target. Approval Center and concurrent
      // clicks compete on the same row; the winning payload is immutable thereafter.
      const payload = { ...await this.payloadFromPost({ ...post, targets }, post.voiceKey, mode, youtube), reviewFingerprint: input.reviewFingerprint };
      const binding = await ApprovalDecisionService.approveSocial(tx, post.approval, payload,
        { id: actor.operatorId, email: actor.label }, "web_approvals", new Date());
      if (!binding) {
        // A competing identical click may already have approved this same review.
        // Return its stored binding instead of a stale error; a changed draft still fails closed.
        const current = await tx.approvalRequest.findFirst({ where: { id: post.approval.id, artistId } });
        if (current && current.status !== ApprovalStatus.pending && current.status !== ApprovalStatus.proposed &&
            (current.payload as { reviewFingerprint?: unknown } | null)?.reviewFingerprint === input.reviewFingerprint &&
            current.contentHash) {
          return { approvalId: current.id, execute: false, revision: current.revision, contentHash: current.contentHash };
        }
      }
      if (!binding) throw new ConflictException("This draft changed since you opened it.");
      const { revision, contentHash } = binding;
      for (const target of targets) {
        await tx.socialPostTarget.update({ where: { id: target.id }, data: {
          enabled: target.enabled, caption: target.caption, title: target.title, tags: target.tags,
          includeFacebookEvent: target.includeFacebookEvent,
          selectedVariantIndex: target.selectedVariantIndex,
          ...(target.youtubeRelease ? { youtubeRelease: target.youtubeRelease as object } : {}),
          status: target.enabled ? "pending" : "skipped"
        } });
      }
      await tx.socialPost.update({ where: { id: post.id }, data: { status: "approved" } });
      await tx.auditEvent.create({ data: {
        artistId, severity: AuditSeverity.info, aggregateType: "ApprovalRequest",
        aggregateId: post.approval.id, action: "approval.approved", actorLabel: actor.label,
        actorOperatorId: actor.operatorId,
        metadata: { actionType: SOCIAL_POST_ACTION_TYPE, ownerApproved: true }
      } });
      return { approvalId: post.approval.id, execute: true, revision, contentHash };
    });
    if (!decision.execute) {
      const current = await this.execution.requirePost(artistId, input.postId);
      if (current.approval?.revision !== decision.revision || current.approval?.contentHash !== decision.contentHash)
        throw new ConflictException("This draft changed since you opened it.");
      // A double-click or an older client may omit YouTube entirely. It cannot
      // execute another click's public, scheduled, unlisted or reused release.
      if (current.targets.some((target) => target.enabled && youtubeReleaseNeedsOwner(target.youtubeRelease) &&
          !input.targets?.some((edit) => edit.id === target.id && edit.enabled && edit.youtubeRelease)) ||
          input.targets?.some((edit) => {
        const row = current.targets.find((target) => target.id === edit.id);
        // A reused video keeps YouTube's details, so compare its reviewed fingerprint instead of the form text.
        const reused = Boolean(edit.youtubeRelease?.sourceTargetId);
        const approvedTargets = (current.approval?.payload as { targets?: Array<{ targetId?: string; youtubeMetadataHash?: string }> } | null)?.targets;
        const textChanged = reused
          ? approvedTargets?.find((target) => target.targetId === edit.id)?.youtubeMetadataHash !== edit.youtubeMetadataHash
          : row?.caption !== edit.caption || row?.title !== (edit.title ?? null) ||
            JSON.stringify(row?.tags) !== JSON.stringify(edit.tags ?? []);
        return !row || row.enabled !== edit.enabled || textChanged ||
          row.includeFacebookEvent !== (edit.includeFacebookEvent ?? false) ||
          !sameYouTubeRelease(row.youtubeRelease, edit.youtubeRelease) ||
          row.selectedVariantIndex !== (edit.selectedVariantIndex ?? 0);
      })) throw new ConflictException("This drop has already been reviewed. Its approved content cannot change.");
      // Failed/uncertain attempts are reads. A separately approved, unclaimed
      // request can still execute after this owner's explicit unchanged review.
      if (current.approval?.status !== ApprovalStatus.approved || current.approval.executionAttemptedAt) {
        return this.execution.getPost(artistId, input.postId);
      }
    }
    try {
      await this.approvals.executeApproved(artistId, decision.approvalId, actor.label, {
        expectedRevision: decision.revision, contentHash: decision.contentHash!, idempotencyKey: sha256(decision.approvalId + decision.contentHash),
        actorOperatorId: actor.operatorId
      });
    } catch (error) {
      const current = await this.execution.requirePost(artistId, input.postId);
      if (current.approval?.revision !== decision.revision) throw new ConflictException("This draft changed since you opened it.");
      if (!current.approval?.executionAttemptedAt) throw error;
      // A competing click won the durable execution claim. Return its persisted
      // state without performing another provider call or changing the snapshot.
    }
    return this.execution.getPost(artistId, input.postId);
  }

  private async payloadFromPost(
    post: {
      id: string;
      voiceKey: SocialVoiceKey;
      mediaAsset: { id: string; updatedAt: Date; byteSize: number; mimeType: string; publicUrl: string; kind: "photo" | "video"; storageKey?: string | null } | null;
      targets: Array<{
        id: string;
        platform: SocialPlatform;
        enabled: boolean;
        caption: string;
        title: string | null;
        tags: string[];
        includeFacebookEvent: boolean;
        facebookEventName: string | null;
        facebookEventStartsAt: Date | null;
        facebookEventPlace: string | null;
        youtubeRelease?: unknown;
        account: { externalAccountId: string; accountLabel: string; voiceKey: SocialVoiceKey; adapterMode?: unknown } | null;
      }>;
    },
    voiceKey: SocialVoiceKey,
    adapterMode: SocialAdapterMode,
    youtube?: Map<string, YouTubeEvidence>
  ): Promise<SocialPostBatchPayload> {
    return {
      postId: post.id,
      adapterMode,
      voiceKey,
      mediaUrl: post.mediaAsset?.storageKey ? undefined : post.mediaAsset?.publicUrl,
      mediaKind: post.mediaAsset?.kind,
      ...(post.mediaAsset && { mediaBinding: {
        id: post.mediaAsset.id, version: post.mediaAsset.updatedAt.getTime(), byteSize: post.mediaAsset.byteSize,
        ...(post.mediaAsset.storageKey && { sha256: await this.execution.mediaDigest(post.mediaAsset.storageKey) }),
        mediaType: post.mediaAsset.mimeType, storageKey: post.mediaAsset.storageKey ?? null
      } }),
      targets: post.targets.map((target) => ({
        targetId: target.id,
        platform: target.platform,
        enabled: target.enabled,
        caption: target.caption,
        title: target.title ?? undefined,
        tags: target.tags,
        ...(target.youtubeRelease ? {
          youtubeRelease: readYouTubeRelease(target.youtubeRelease) ?? undefined, ...youtube?.get(target.id)
        } : {}),
        includeFacebookEvent: target.includeFacebookEvent,
        facebookEventName: target.facebookEventName ?? undefined,
        facebookEventStartsAt: target.facebookEventStartsAt?.toISOString(),
        facebookEventPlace: target.facebookEventPlace ?? undefined,
        accountAdapterMode: reviewedAccountMode(adapterMode, target.account),
        accountExternalId: target.account?.externalAccountId,
        accountLabel: target.account?.accountLabel,
        accountVoiceKey: target.account?.voiceKey
      }))
    };
  }

  private async resolveShow(artistId: string, input: SocialDropInput) {
    if (!input.eventId) return null;
    const event = await this.prisma.client.bandEvent.findFirst({
      where: { id: input.eventId, artistId },
      select: { title: true, startsAt: true, locationName: true }
    });
    try {
      return resolveRecordedSocialShow({ eventId: input.eventId, event });
    } catch (error) {
      const message = error instanceof Error ? error.message : SOCIAL_SHOW_NOT_RECORDED;
      throw new BadRequestException(message);
    }
  }

}
