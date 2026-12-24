import { isDeepStrictEqual } from "node:util";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import {
  AUTOMATION_APPROVER_LABEL,
  type CommentAlerts,
  classifySocialInbox,
  inboxTextRejected,
  isEditableSocialReply,
  redactInboxText,
  socialReplyAutomationFlags,
  cleanConfirmedFacts,
  draftSocialInboxReply,
  parseSocialInboxApproval,
  parseSocialInboxCategory,
  parseSocialInboxIngest,
  presentSocialInboxItem,
  presentSocialInboxList,
  resolveSocialInboxVoice,
  socialInboxApprovalNotice,
  socialInboxDraftFlags,
  socialInboxLocalExternalId,
  socialInboxOptedOut,
  socialInboxReplyClaimsUnstatedAttendance,
  socialInboxSameAuthor,
  socialInboxSameLocalWording,
  socialInboxReplySourceKey,
  socialInboxApprovalPayload,
  SOCIAL_INBOX_APPROVAL_ACTION,
  SOCIAL_INBOX_APPROVAL_VERSION,
  SOCIAL_INBOX_FETCH_CAP,
  SOCIAL_INBOX_VERSION,
  SocialInboxInputError,
  type SocialInboxApprovalResult,
  type SocialInboxDraftResult,
  type SocialInboxList,
  type SocialInboxRecordResult,
  type SocialPlatform,
  type SocialInboxKind,
  type SocialInboxTriage
} from "@storyboard/shared";
import { approvedOwnerReview, commentApprovalBinding, ownerDecision, parseCommentChange, readCommentAlerts, matchesCommentReview, requireReviewOwner, reviewableComment, savedReplyKeys } from "./comment-review";
import { Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { AutomationService, lockAutomationArtist } from "../automation/automation.service";
import { mockSocialReplySender, SOCIAL_REPLY_SENDER, type SocialReplySender } from "../automation/social-reply-sender";
import { PrismaService } from "../prisma/prisma.service";

type InboxDb = PrismaService["client"] | Prisma.TransactionClient;
type InboxSource = { id: string; platform: SocialPlatform; authorLabel: string; body: string };
type InboxContext = { name: string; voiceKey: SocialInboxList["voiceKey"]; facts: string[] };

const TRIAGE = ["thanks", "question", "booking", "troll", "spam", "unknown"] as const;
const PLATFORMS = ["facebook", "instagram", "youtube", "tiktok"] as const;
const KINDS = ["comment", "dm"] as const;

/**
 * Local inbox triage, reply drafts, and batch approval.
 * Approval writes local ApprovalRequest rows only. Nothing here calls a network or sends a reply.
 * Standing auto-rules stay off unless the band owner sets social replies to
 * Auto within rules (see `autoReplyIfAllowed`).
 */
@Injectable()
export class SocialInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly automation?: AutomationService,
    @Optional() @Inject(SOCIAL_REPLY_SENDER) private readonly replySender: SocialReplySender = mockSocialReplySender
  ) {}

  /**
   * Controlled Automation for one recorded DM. Nothing happens unless
   * social replies are on Auto within rules. Comments stay on owner review.
   * Spam, trolls, opt-outs, money or booking asks, unknown facts, TikTok,
   * Pause all, quiet hours, and the daily cap always hold for a person.
   * The approval source key makes a retry a no-op.
   */
  async autoReplyIfAllowed(artistId: string, itemId: string, actor: { label: string; operatorId: string }, now = new Date()) {
    const none = (reason: string) => ({ itemId, decision: "require_approval" as const, reason, executed: false, changed: false });
    if (!this.automation) return none("approve_first");
    const automation = this.automation;
    const { settings } = await automation.settings(artistId);
    if (settings.socialRepliesLevel !== "AUTO_WITHIN_RULES") {
      return { ...none(settings.socialRepliesLevel === "DRAFT_ONLY" ? "draft_only" : "approve_first"),
        decision: settings.socialRepliesLevel === "DRAFT_ONLY" ? "draft_only" as const : "require_approval" as const };
    }
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(itemId)) throw new NotFoundException("Inbox item not found");
    const existing = await this.prisma.client.socialInboxItem.findFirst({ where: { id: itemId, artistId }, include: { replies: true } });
    if (!existing) throw new NotFoundException("Inbox item not found");
    const locked = (replies: { approvalRequestId: string | null; status: string }[]) =>
      replies.some((reply) => !isEditableSocialReply(reply));
    if (existing.kind === "comment") return none("owner_review");
    if (existing.ownerReviewOnly || locked(existing.replies)) return none("already_reviewed");
    if (!existing.replies.some((reply) => reply.status === "drafted" || reply.status === "skipped")) {
      await this.draftReply(artistId, itemId, actor, now);
    }
    const result = await this.prisma.client.$transaction(async (tx) => {
      await lockAutomationArtist(tx, artistId);
      const item = await tx.socialInboxItem.findFirst({
        where: { id: itemId, artistId },
        include: { replies: { orderBy: [{ createdAt: "desc" }, { id: "asc" }] } }
      });
      if (!item || item.artistId !== artistId) throw new NotFoundException("Inbox item not found");
      if (item.kind === "comment") return { decision: "require_approval" as const, reason: "owner_review", executed: false };
      if (item.ownerReviewOnly || locked(item.replies)) return { decision: "require_approval" as const, reason: "already_reviewed", executed: false };
      const draft = item.replies.find((reply) => reply.status === "drafted" || reply.status === "skipped");
      const platform = item.platform as SocialPlatform;
      // Auto holds must follow the current message, not a stored label that can lag a later classify rule.
      const triage = classifySocialInbox(item.body);
      const needsReply = triage !== "spam" && triage !== "troll";
      if (item.triage !== triage || item.needsReply !== needsReply) {
        await tx.socialInboxItem.update({
          where: { id: item.id },
          data: { triage, needsReply }
        });
      }
      const willReply = Boolean(draft && draft.status === "drafted" && !draft.body.startsWith("No reply."));
      const needsJeff = Boolean(draft && (draft.body.includes("Needs Jeff") || socialInboxDraftFlags(draft.body).needsJeff));
      const flags = socialReplyAutomationFlags({ triage, body: item.body, willReply, needsJeff });
      // A later opt-out from the same recorded author must hold an earlier open draft.
      const authorOptedOut = await this.recordedAuthorOptedOut(tx, artistId, item);
      if (authorOptedOut) flags.isOptedOut = true;
      // TikTok replies are manual reminders only.
      if (platform === "tiktok" || !PLATFORMS.includes(platform) || !KINDS.includes(item.kind as typeof KINDS[number])) flags.isUnclearIntent = true;
      // A redacted DM stays off Auto, matching the bulk-approval hold.
      if (draft && this.unreadableSocialReply(item, draft.body)) flags.isUnclearIntent = true;
      const decision = await automation.decide(artistId, "social_replies", flags, now, [
        { text: draft?.body ?? "", metadata: { inboundText: item.body } }
      ], tx);
      if (item.replies.length > 1) {
        await automation.recordHeld(tx, artistId, "social_replies", decision, {
          inboxItemId: item.id, triage, reason: "multiple_replies", summary: "Held competing reply drafts for review."
        });
        return { decision: "require_approval" as const, reason: "multiple_replies", executed: false };
      }
      // Keep Auto from sending a draft that current facts or rules would not write.
      if (decision.decision === "auto_execute" && draft && !authorOptedOut
        && await this.staleUneditedDraft(tx, artistId, item, draft.id)) {
        await automation.recordHeld(tx, artistId, "social_replies", decision, {
          inboxItemId: item.id, triage, reason: "stale_draft", summary: "Held an out-of-date reply for review."
        });
        return { decision: "require_approval" as const, reason: "stale_draft", executed: false };
      }
      if (decision.decision !== "auto_execute" || !draft) {
        await automation.recordHeld(tx, artistId, "social_replies", decision, {
          inboxItemId: item.id, triage, summary: `Held a ${platform} ${item.kind} for review (${decision.reason.replaceAll("_", " ")}).`
        });
        return { decision: decision.decision === "auto_execute" ? "require_approval" as const : decision.decision, reason: decision.reason, executed: false };
      }
      const spec = socialInboxApprovalPayload({ id: item.id, platform, kind: item.kind as SocialInboxKind, triage }, { id: draft.id, willReply });
      const prior = await tx.approvalRequest.findUnique({ where: { artistId_sourceKey: { artistId, sourceKey: spec.sourceKey } } });
      if (prior) return { decision: "require_approval" as const, reason: "already_reviewed", executed: false };
      const real = this.replySender.mode === "real";
      const approval = await tx.approvalRequest.create({ data: {
        artistId, title: spec.title, status: "approved", actionType: spec.actionType,
        payload: { ...spec.payload, automated: true, delivery: real ? "sent" : "simulated", sends: real } as Prisma.InputJsonObject,
        sourceKey: spec.sourceKey, proposedBy: "Duder", approvedBy: AUTOMATION_APPROVER_LABEL, approvedAt: now,
        executionAttemptedAt: now
      } });
      const receipt = await this.replySender.send({ artistId, platform, kind: item.kind, externalId: item.externalId, body: draft.body, draftId: draft.id });
      await tx.socialReplyDraft.update({ where: { id: draft.id }, data: {
        status: real ? "sent" : "approved", approvalRequestId: approval.id, approvedBy: AUTOMATION_APPROVER_LABEL,
        approvedAt: now, sentExternalId: receipt.externalId
      } });
      await automation.recordAuto(tx, artistId, "social_replies", {
        ...decision.score, inboxItemId: item.id, draftId: draft.id, approvalId: approval.id, platform, triage,
        adapterMode: this.replySender.mode, delivery: real ? "sent" : "simulated",
        todayAutoCount: decision.todayAutoCount + 1,
        summary: `Auto replied to a ${platform} ${item.kind}${real ? "" : " (simulated delivery)"}.`
      }, decision.ruleOwnerId);
      return { decision: "auto_execute" as const, reason: decision.reason, executed: true };
    });
    return { itemId, ...result, changed: true };
  }

  /** Runs open inbox items for this band through the automation dial, oldest first. */
  async processAutoReplies(artistId: string, actor: { label: string; operatorId: string }, now = new Date()) {
    const results: Awaited<ReturnType<SocialInboxService["autoReplyIfAllowed"]>>[] = [];
    if (!this.automation) return { checked: 0, executed: 0, results };
    const { settings } = await this.automation.settings(artistId);
    if (settings.pausedAll || settings.socialRepliesLevel !== "AUTO_WITHIN_RULES") return { checked: 0, executed: 0, results };
    // Page past spam and trolls without trusting stale triage flags. Keep the 50-decision limit.
    const due: { id: string }[] = [];
    let cursor: string | undefined;
    while (due.length < 50) {
      const page = await this.prisma.client.socialInboxItem.findMany({
        where: { artistId, kind: "dm", ownerReviewOnly: false, replies: { none: { OR: [{ approvalRequestId: { not: null } }, { status: { in: ["approved", "pending_approval", "sent", "failed"] } }] } } },
        orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        take: SOCIAL_INBOX_FETCH_CAP, select: { id: true, body: true }
      });
      for (const row of page) {
        const triage = classifySocialInbox(row.body);
        if (triage !== "spam" && triage !== "troll") due.push({ id: row.id });
        if (due.length === 50) break;
      }
      if (page.length < SOCIAL_INBOX_FETCH_CAP) break;
      cursor = page[page.length - 1]!.id;
    }
    for (const { id } of due) {
      const result = await this.autoReplyIfAllowed(artistId, id, actor, now);
      results.push(result);
      if (["daily_cap_reached", "quiet_hours", "automation_paused"].includes(result.reason)) break;
    }
    return { checked: results.length, executed: results.filter((row) => row.executed).length, results };
  }

  /** Home shows a private reminder derived from open drafts, never comment text. */
  async commentAlerts(artistId: string, operatorId: string): Promise<CommentAlerts> {
    return readCommentAlerts(this.prisma.client, artistId, operatorId);
  }

  async commentReview(artistId: string, operatorId: string, draftId: string) {
    return this.prisma.client.$transaction(async (tx) => {
      await requireReviewOwner(tx, artistId, operatorId);
      const row = await tx.socialInboxItem.findFirst({
        where: { artistId, replies: { some: { id: draftId } } }, include: { replies: { take: 2 } }
      });
      const candidate = row && ownerDecision(row, operatorId);
      if (!candidate || candidate.draftId !== draftId) throw new NotFoundException("This review is no longer available.");
      if (await this.savedReplyApproval(tx, artistId, draftId)) {
        throw new NotFoundException("This review is no longer available.");
      }
      // An unedited draft must still be the reply current rules would write.
      // A later opt-out from the same recorded author also keeps the review skip-only.
      if (!candidate.skipOnly && row && (
        await this.recordedAuthorOptedOut(tx, artistId, row)
        || await this.staleUneditedDraft(tx, artistId, row, draftId)
      )) {
        return { ...candidate, reply: "", skipOnly: true as const };
      }
      return candidate;
    });
  }

  async reviseComment(
    artistId: string, draftId: string, input: unknown, actor: { label: string; operatorId: string }
  ) {
    const change = parseCommentChange(input);
    return this.prisma.client.$transaction(async (tx) => {
      await lockAutomationArtist(tx, artistId);
      await requireReviewOwner(tx, artistId, actor.operatorId);
      const item = await tx.socialInboxItem.findFirst({
        where: { artistId, replies: { some: { id: draftId } } }, include: { replies: { take: 2 } }
      });
      let review = item && (change.action === "skip" ? ownerDecision : reviewableComment)(item, actor.operatorId);
      if (item && await this.recordedAuthorOptedOut(tx, artistId, item)) {
        if (change.action === "edit") {
          throw new ConflictException("This person asked for no more replies. Skip this comment. Nothing was sent.");
        }
        if (review && !review.skipOnly) review = { ...review, reply: "", skipOnly: true };
      } else if (item && review && !review.skipOnly
        && await this.staleUneditedDraft(tx, artistId, item, draftId)) {
        if (change.action === "edit") {
          throw new ConflictException("This reply is out of date. Draft it again in Social inbox. Nothing was sent.");
        }
        review = { ...review, reply: "", skipOnly: true };
      }
      if (!item || !review || review.draftId !== draftId || !matchesCommentReview(review, change.review)) {
        throw new ConflictException("This reply has changed. Check Social inbox.");
      }
      if (await this.savedReplyApproval(tx, artistId, draftId)) {
        throw new ConflictException("The approval record needs checking. Nothing was sent.");
      }
      const skip = change.action === "skip";
      const body = change.action === "edit" ? change.reply : "No reply. Skipped by the band owner.";
      if (!skip && body === review.reply) throw new BadRequestException("Change the reply before saving.");
      if (!skip && socialInboxReplyClaimsUnstatedAttendance(body, item.body)) {
        throw new BadRequestException("Check the wording for private or sensitive details before saving.");
      }
      const removed = await tx.socialReplyDraft.deleteMany({
        where: { id: draftId, inboxItemId: item.id, approvalRequestId: null, status: { in: ["drafted", "pending_approval"] } }
      });
      if (removed.count !== 1) throw new ConflictException("This reply has changed. Check Social inbox.");
      await tx.socialInboxItem.update({
        where: { id: item.id }, data: { ownerReviewOnly: true, needsReply: !skip }
      });
      const saved = await tx.socialReplyDraft.create({
        data: { inboxItemId: item.id, body, status: skip ? "skipped" : "pending_approval" }
      });
      const next = skip ? null : reviewableComment({ ...item, ownerReviewOnly: true, replies: [saved] }, actor.operatorId);
      if (!skip && !next) throw new BadRequestException("Check the wording for private or sensitive details before saving.");
      await this.audit.log({
        artistId, aggregateType: "SocialReplyDraft", aggregateId: saved.id,
        actorLabel: actor.label, actorOperatorId: actor.operatorId,
        action: skip ? "social_inbox.owner_skipped" : "social_inbox.owner_edited",
        metadata: { itemId: item.id, previousDraftId: draftId, sends: false, publishes: false, externalWrites: false }
      }, tx);
      return { artistId, previousDraftId: draftId, action: change.action, nextDraftId: next?.draftId ?? null, sends: false };
    });
  }

  async listInbox(artistId: string, category?: unknown): Promise<SocialInboxList> {
    return this.listOn(this.prisma.client, artistId, this.category(category));
  }

  /**
   * Records one pasted or manual inbox item for this band.
   * The same paste is kept once. No platform is called.
   */
  async recordItem(
    artistId: string,
    raw: unknown,
    actor: { label: string; operatorId: string },
    now = new Date()
  ): Promise<SocialInboxRecordResult> {
    let parsed;
    try {
      parsed = parseSocialInboxIngest(raw, now);
    } catch (error) {
      if (error instanceof SocialInboxInputError) throw new BadRequestException(error.message);
      throw error;
    }
    const externalId = parsed.externalId ?? socialInboxLocalExternalId(parsed);
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        await lockAutomationArtist(tx, artistId);
        const ctx = await this.context(tx, artistId);
        const triage = classifySocialInbox(parsed.body);
        const needsReply = triage !== "spam" && triage !== "troll";
        const existing = await tx.socialInboxItem.findUnique({
          where: {
            artistId_platform_kind_externalId: {
              artistId,
              platform: parsed.platform,
              kind: parsed.kind,
              externalId
            }
          },
          include: { replies: true }
        });
        if (existing && existing.artistId !== artistId) throw new NotFoundException("Inbox item not found");
        let recordedId: string;
        if (!existing) {
          const created = await tx.socialInboxItem.create({
            data: {
              artistId,
              platform: parsed.platform,
              kind: parsed.kind,
              externalId,
              authorLabel: parsed.authorLabel,
              body: parsed.body,
              triage,
              needsReply,
              receivedAt: parsed.receivedAt
            }
          });
          recordedId = created.id;
          await this.audit.log({
            artistId,
            aggregateType: "SocialInboxItem",
            aggregateId: created.id,
            action: "social_inbox.recorded",
            actorLabel: actor.label,
            actorOperatorId: actor.operatorId,
            metadata: this.auditMetadata(parsed.platform, parsed.kind, triage)
          }, tx);
        } else {
          let locked = existing.replies.some((reply) => !isEditableSocialReply(reply)
            && !(existing.ownerReviewOnly && reply.status === "pending_approval" && reply.approvalRequestId === null));
          if (!locked) {
            locked = (await savedReplyKeys(tx, artistId, existing.replies.map(reply => reply.id))).size > 0;
          }
          const sameText = parsed.externalId
            ? existing.body === parsed.body && existing.authorLabel === parsed.authorLabel
            : socialInboxSameLocalWording(existing, parsed);
          recordedId = existing.id;
          if (locked && !sameText) {
            throw new ConflictException("This comment already has a reviewed reply. The new wording was not saved. Nothing was sent.");
          }
          if (locked || sameText) {
            if (!locked && sameText && !existing.ownerReviewOnly
              && (existing.triage !== triage || existing.needsReply !== needsReply)) {
              await tx.socialInboxItem.update({
                where: { id: existing.id },
                data: { triage, needsReply }
              });
              existing.triage = triage;
              existing.needsReply = needsReply;
            }
            await this.audit.log({
              artistId,
              aggregateType: "SocialInboxItem",
              aggregateId: existing.id,
              action: "social_inbox.record_replayed",
              actorLabel: actor.label,
              actorOperatorId: actor.operatorId,
              metadata: this.auditMetadata(existing.platform, existing.kind, existing.triage)
            }, tx);
          } else {
            await tx.socialInboxItem.update({
              where: { id: existing.id },
              data: {
                authorLabel: parsed.authorLabel,
                body: parsed.body,
                triage,
                needsReply,
                receivedAt: parsed.receivedAt
              }
            });
            await tx.socialReplyDraft.deleteMany({
              where: { inboxItemId: existing.id, approvalRequestId: null,
                status: { in: existing.ownerReviewOnly ? ["drafted", "skipped", "pending_approval"] : ["drafted", "skipped"] } }
            });
            await this.audit.log({
              artistId,
              aggregateType: "SocialInboxItem",
              aggregateId: existing.id,
              action: "social_inbox.record_refreshed",
              actorLabel: actor.label,
              actorOperatorId: actor.operatorId,
              metadata: this.auditMetadata(parsed.platform, parsed.kind, triage)
            }, tx);
          }
        }
        const list = await this.listOn(tx, artistId, null, ctx);
        const siblings = existing ? [] : await tx.socialInboxItem.findMany({
          where: {
            artistId, platform: parsed.platform, kind: parsed.kind
          }
        });
        const possibleEdit = siblings.some((row) => {
          const triage = classifySocialInbox(row.body);
          return row.id !== recordedId
            && triage !== "spam" && triage !== "troll"
            && socialInboxSameAuthor(row.authorLabel, parsed.authorLabel)
            && row.body !== parsed.body;
        });
        return { ...list, recordedId, possibleEdit };
      });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("This inbox item was just recorded. Reload to see it. Nothing was sent.");
      }
      throw error;
    }
  }

  /**
   * Saves one local reply draft in this band's voice.
   * Unknown facts are flagged for Jeff. No platform is called.
   */
  async draftReply(
    artistId: string,
    id: string,
    actor: { label: string; operatorId: string },
    now = new Date()
  ): Promise<SocialInboxDraftResult> {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new NotFoundException("Inbox item not found");
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        await lockAutomationArtist(tx, artistId);
        const ctx = await this.context(tx, artistId);
        const item = await tx.socialInboxItem.findFirst({
          where: { id, artistId },
          include: { replies: { orderBy: [{ createdAt: "desc" }, { id: "asc" }] } }
        });
        if (!item || item.artistId !== artistId) throw new NotFoundException("Inbox item not found");
        if (!PLATFORMS.includes(item.platform as typeof PLATFORMS[number]) || !KINDS.includes(item.kind as typeof KINDS[number])) {
          throw new BadRequestException("This inbox item could not be read. Nothing was sent.");
        }
        if (item.ownerReviewOnly && item.replies.some(reply => reply.status !== "drafted" || reply.approvalRequestId !== null)) {
          throw new ConflictException("The owner already edited or skipped this comment.");
        }
        if (item.replies.some((reply) => reply.status === "failed")) {
          throw new ConflictException("Delivery needs checking. Check the original conversation before replying.");
        }
        if (item.replies.some((reply) => reply.status === "sent" || reply.status === "pending_approval")) {
          throw new ConflictException("A reply has already been sent or submitted for review. Check the conversation.");
        }
        const locked = item.replies.some((reply) => !isEditableSocialReply(reply));
        if (locked) throw new ConflictException("This reply is already approved. Nothing was sent.");
        if ((await savedReplyKeys(tx, artistId, item.replies.map(reply => reply.id))).size) {
          throw new ConflictException("The approval record needs checking. Check the original conversation before replying.");
        }
        // Draft from the current comment text. A stored label can lag a later classify rule.
        const triage = classifySocialInbox(item.body);
        const needsReply = triage !== "spam" && triage !== "troll";
        if (item.triage !== triage || item.needsReply !== needsReply) {
          await tx.socialInboxItem.update({
            where: { id: item.id },
            data: { triage, needsReply }
          });
        }
        const authorOptedOut = await this.recordedAuthorOptedOut(tx, artistId, item);
        const drafted = this.currentLocalDraft(item, ctx, authorOptedOut);
        // Review selections refer to the exact wording displayed on the device.
        const editable = item.replies.filter(isEditableSocialReply);
        const current = editable[0];
        const unchanged = editable.length === 1 && current?.body === drafted.body && current.status === drafted.status;
        if (current && !unchanged) {
          const removed = await tx.socialReplyDraft.deleteMany({
            where: { inboxItemId: item.id, approvalRequestId: null, status: { in: ["drafted", "skipped"] } }
          });
          if (removed.count !== editable.length) {
            throw new ConflictException("Reload to review the latest reply. Nothing was sent.");
          }
        }
        const saved = unchanged && current
          ? current
          : await tx.socialReplyDraft.create({
            data: { inboxItemId: item.id, body: drafted.body, status: drafted.status }
          });
        if (saved.inboxItemId !== item.id) throw new NotFoundException("Inbox item not found");
        await this.audit.log({
          artistId,
          aggregateType: "SocialReplyDraft",
          aggregateId: saved.id,
          action: current ? "social_inbox.reply_redrafted" : "social_inbox.reply_drafted",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: {
            ...this.auditMetadata(item.platform, item.kind, triage),
            needsJeff: drafted.needsJeff,
            willReply: drafted.willReply,
            observedAt: now.toISOString()
          }
        }, tx);
        const list = await this.listOn(tx, artistId, null, ctx);
        return { ...list, itemId: item.id, draftId: saved.id };
      });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      throw error;
    }
  }

  /**
   * Approves the selected drafts in one pass.
   * Each draft gets one local ApprovalRequest. Re-approval does not add another.
   * No send log is written and no platform is called.
   */
  async approveSelected(
    artistId: string,
    raw: unknown,
    actor: { label: string; operatorId: string },
    now = new Date(),
    ownerReview?: { reviewed: unknown }
  ): Promise<SocialInboxApprovalResult> {
    let parsed;
    try {
      parsed = parseSocialInboxApproval(raw);
    } catch (error) {
      if (error instanceof SocialInboxInputError) throw new BadRequestException(error.message);
      throw error;
    }
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        await lockAutomationArtist(tx, artistId);
        if (ownerReview) await requireReviewOwner(tx, artistId, actor.operatorId);
        const rows = await tx.socialReplyDraft.findMany({
          where: { id: { in: parsed.draftIds } },
          include: { inboxItem: true }
        });
        const found = new Map(rows.map((row) => [row.id, row]));
        const selected = parsed.draftIds.map((id) => found.get(id));
        if (selected.some((row) => !row || row.inboxItem.artistId !== artistId)) {
          throw new NotFoundException("Reply unavailable or revised. Reload to review the latest wording. Nothing was sent.");
        }
        if (ownerReview) {
          const [row] = rows;
          const recorded = row && rows.length === 1 && parsed.draftIds.length === 1
            ? { ...row.inboxItem, replies: [row] } : null;
          const open = recorded && reviewableComment(recorded, actor.operatorId);
          const current = open ?? (recorded && approvedOwnerReview(recorded, actor.operatorId));
          if (!current || current.skipOnly || !matchesCommentReview(current, ownerReview.reviewed)) {
            throw new ConflictException("This review changed. Reopen the original comment before deciding.");
          }
          if (recorded && open
            && await this.recordedAuthorOptedOut(tx, artistId, recorded)) {
            throw new ConflictException("This person asked for no more replies. Skip this comment. Nothing was sent.");
          }
          if (recorded && open
            && await this.staleUneditedDraft(tx, artistId, recorded, current.draftId)) {
            throw new ConflictException("This reply is out of date. Draft it again in Social inbox. Nothing was sent.");
          }
          if (socialInboxDraftFlags(current.reply).needsJeff) {
            throw new ConflictException("Add the missing facts or edit the reply before approving.");
          }
          if (recorded && socialInboxReplyClaimsUnstatedAttendance(current.reply, recorded.body)) {
            throw new ConflictException("Edit the reply so it does not claim attendance or watching unless the comment says so.");
          }
        }
        // Old concurrent drafts may predate the per-band lock. Never guess which one is current.
        const siblings = await tx.socialReplyDraft.findMany({
          where: { inboxItemId: { in: rows.map((row) => row.inboxItemId) } },
          select: { inboxItemId: true, status: true, approvalRequestId: true }
        });
        for (const row of rows) {
          const replies = siblings.filter((reply) => reply.inboxItemId === row.inboxItemId);
          // An owner edit is stored as pending_approval until that same owner approves it.
          if (row.inboxItem.ownerReviewOnly) {
            if (replies.some((reply) => reply.status === "failed")) {
              throw new ConflictException("Delivery needs checking. Check the original conversation before replying.");
            }
            if (replies.some((reply) => reply.status === "sent")) {
              throw new ConflictException("A reply has already been sent or submitted for review. Check the conversation.");
            }
            if (!ownerReview || replies.length !== 1) {
              throw new ConflictException("This comment needs its own owner review.");
            }
            continue;
          }
          if (replies.some((reply) => reply.status === "failed")) {
            throw new ConflictException("Delivery needs checking. Check the original conversation before replying.");
          }
          if (replies.some((reply) => reply.status === "sent" || reply.status === "pending_approval")) {
            throw new ConflictException("A reply has already been sent or submitted for review. Check the conversation.");
          }
          if (row.inboxItem.kind === "comment") {
            const alreadyApproved = row.status === "approved" && Boolean(row.approvalRequestId);
            if ((!ownerReview && !alreadyApproved) || replies.length !== 1) {
              throw new ConflictException("This comment needs its own owner review.");
            }
            // The full source and draft were rechecked above under the band lock.
            continue;
          }
          if (row.status === "approved" && row.approvalRequestId) continue;
          if (!isEditableSocialReply(row)) {
            throw new ConflictException("This reply is no longer available for approval.");
          }
          if (replies.length === 1) continue;
          if (replies.some((reply) => !isEditableSocialReply(reply))) {
            throw new ConflictException("This comment already has a reviewed reply. Check the conversation.");
          }
          throw new ConflictException("Multiple replies exist for a comment. Redraft and review it again. Nothing was sent.");
        }
        const openDMs = rows.filter(draft => draft.inboxItem.kind === "dm"
          && !(draft.status === "approved" && draft.approvalRequestId));
        const ctx = await this.context(tx, artistId);
        if (openDMs.length) {
          const optedOut = await this.authorOptOutCheck(tx, artistId, openDMs.map(draft => draft.inboxItem.platform));
          for (const draft of openDMs) {
            const item = draft.inboxItem;
            if (this.unreadableSocialReply(item, draft.body)) {
              throw new ConflictException("This reply could not be read. Nothing was sent.");
            }
            if (item.platform === "tiktok") {
              throw new ConflictException("BandDuder does not reply on TikTok. Nothing was sent.");
            }
            const authorOptedOut = optedOut(item);
            if (authorOptedOut && !draft.body.startsWith("No reply.")) {
              throw new ConflictException("This person asked for no more replies. Draft that reply again. Nothing was sent.");
            }
            if (socialInboxDraftFlags(draft.body).needsJeff) {
              throw new ConflictException("Add the missing facts and draft that reply again. Nothing was sent.");
            }
            // Even a saved skip must still be the exact decision current rules would produce.
            const expected = this.currentLocalDraft(item, ctx, authorOptedOut);
            if (draft.status !== expected.status || draft.body !== expected.body) {
              throw new ConflictException("This reply is out of date. Draft that reply again. Nothing was sent.");
            }
          }
        }
        const saved = await this.replyApprovals(tx, artistId, parsed.draftIds);
        const planned = [];
        for (const draft of selected) {
          if (!draft || draft.inboxItem.artistId !== artistId) throw new NotFoundException("Reply unavailable or revised. Reload to review the latest wording. Nothing was sent.");
          const platform = draft.inboxItem.platform;
          const kind = draft.inboxItem.kind;
          const triage = classifySocialInbox(draft.inboxItem.body);
          if (!PLATFORMS.includes(platform as typeof PLATFORMS[number]) || !KINDS.includes(kind as typeof KINDS[number]) || !TRIAGE.includes(triage)) {
            throw new BadRequestException("This reply could not be read. Nothing was sent.");
          }
          const willReply = !draft.body.startsWith("No reply.");
          const spec = socialInboxApprovalPayload({
            id: draft.inboxItem.id,
            platform: platform as SocialPlatform,
            kind: kind as SocialInboxKind,
            triage: triage as SocialInboxTriage
          }, { id: draft.id, willReply });
          const existing = saved.get(spec.sourceKey);
          if (draft.status === "approved" && (!existing || draft.approvalRequestId !== existing.id)) {
            throw new ConflictException("The approval record needs checking. Nothing was sent.");
          }
          const binding = commentApprovalBinding(draft.inboxItem, draft);
          if (existing) {
            if (draft.sentExternalId || this.replyReceipt(existing, artistId, draft.id, draft.inboxItem.id) !== "local") {
              throw new ConflictException("This reply is already tied to different work. Check the original conversation.");
            }
            if (!this.matchesCommentBinding(existing.payload, binding, Boolean(ownerReview))) {
              throw new ConflictException("The comment or reply no longer matches what the owner approved. Check Social inbox.");
            }
            // A saved approval can replay only while this draft is still linked to it.
            if (draft.status !== "approved" || draft.approvalRequestId !== existing.id) {
              throw new ConflictException("The approval record needs checking. Nothing was sent.");
            }
          }
          // Only an individual owner review confirms the full wording. Bulk approvals stay unbound.
          const payload = ownerReview
            ? { ...spec.payload, individualOwnerReview: true, commentBinding: binding }
            : spec.payload;
          planned.push({ draft, spec, payload, existing });
        }
        const approvals: { id: string; draftId: string }[] = [];
        let createdCount = 0;
        for (const { draft, spec, payload, existing } of planned) {
          const approval = existing ?? await tx.approvalRequest.create({
            data: {
              artistId,
              title: spec.title,
              status: "approved",
              actionType: spec.actionType,
              payload: payload as Prisma.InputJsonObject,
              sourceKey: spec.sourceKey,
              proposedBy: actor.label,
              approvedBy: actor.label,
              approvedAt: now
            }
          });
          if (!existing) createdCount += 1;
          if (approval.artistId !== artistId) throw new NotFoundException("Reply unavailable or revised. Reload to review the latest wording. Nothing was sent.");
          if (draft.status !== "approved" || draft.approvalRequestId !== approval.id || !draft.approvedAt) {
            await tx.socialReplyDraft.update({
              where: { id: draft.id },
              data: {
                status: "approved",
                approvalRequestId: approval.id,
                approvedBy: actor.label,
                approvedAt: draft.approvedAt ?? now
              }
            });
          }
          approvals.push({ id: approval.id, draftId: draft.id });
        }
        await this.audit.log({
          artistId,
          aggregateType: "SocialInboxItem",
          aggregateId: selected[0]?.inboxItem.id ?? artistId,
          action: createdCount === 0 ? "social_inbox.approve_replayed" : "social_inbox.approved",
          actorLabel: actor.label,
          actorOperatorId: actor.operatorId,
          metadata: {
            // IDs only. They tie this owner's operator ID to the bound approval.
            ...(ownerReview ? { individualOwnerReview: true, approvals } : {}),
            draftCount: parsed.draftIds.length,
            createdCount,
            approvalCount: approvals.length,
            autoRulesEnabled: false,
            publishes: false,
            externalWrites: false,
            sends: false
          }
        }, tx);
        const list = await this.listOn(tx, artistId, null, ctx);
        return {
          version: SOCIAL_INBOX_VERSION,
          artistId,
          createdCount,
          approvalCount: approvals.length,
          approvals,
          autoRulesEnabled: false as const,
          publishes: false as const,
          externalWrites: false as const,
          sends: false as const,
          notice: socialInboxApprovalNotice(),
          list
        };
      });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof NotFoundException) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("This reply was just approved. Reload to see it. Nothing was sent.");
      }
      throw error;
    }
  }

  private unreadableSocialReply(item: { authorLabel: string; body: string }, draftBody: string) {
    return redactInboxText(item.authorLabel).redacted
      || redactInboxText(item.body).redacted
      || redactInboxText(draftBody).redacted
      || [item.authorLabel, item.body, draftBody].some((value) => inboxTextRejected(value));
  }

  private savedReplyApproval(db: InboxDb, artistId: string, draftId: string) {
    return db.approvalRequest.findUnique({
      where: { artistId_sourceKey: { artistId, sourceKey: socialInboxReplySourceKey(draftId) } },
      select: { id: true }
    });
  }

  private async replyApprovals(db: InboxDb, artistId: string, draftIds: string[]) {
    const rows = draftIds.length ? await db.approvalRequest.findMany({
      where: { artistId, sourceKey: { in: draftIds.map(socialInboxReplySourceKey) } },
      select: {
        id: true, artistId: true, sourceKey: true, actionType: true, status: true,
        approvedAt: true, executionAttemptedAt: true, payload: true
      }
    }) : [];
    return new Map(rows.map(row => [row.sourceKey, row]));
  }

  private category(value: unknown) {
    try {
      return parseSocialInboxCategory(value);
    } catch (error) {
      if (error instanceof SocialInboxInputError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  private replyReceipt(
    existing: {
      artistId: string;
      actionType: string;
      status: string;
      sourceKey: string | null;
      approvedAt: Date | null;
      executionAttemptedAt: Date | null;
      payload: unknown;
    },
    artistId: string,
    draftId: string,
    inboxItemId: string
  ) {
    const payload = existing.payload && typeof existing.payload === "object" && !Array.isArray(existing.payload)
      ? existing.payload as Record<string, unknown>
      : {};
    const same = payload.version === SOCIAL_INBOX_APPROVAL_VERSION
      && payload.draftId === draftId
      && payload.inboxItemId === inboxItemId
      && payload.publishes === false
      && payload.externalWrites === false
      && payload.sends === false;
    if (!same || existing.artistId !== artistId || existing.actionType !== SOCIAL_INBOX_APPROVAL_ACTION
      || existing.status !== "approved" || !existing.approvedAt) return null;
    if (payload.automated === true && payload.delivery === "simulated" && existing.executionAttemptedAt) return "simulated";
    return !existing.executionAttemptedAt && !payload.automated && !payload.delivery ? "local" : null;
  }

  /** Older and bulk approvals have no binding. Keep their replay, but never upgrade one to an owner review. */
  private matchesCommentBinding(
    payload: unknown,
    expected: ReturnType<typeof commentApprovalBinding>,
    required: boolean
  ) {
    const saved = payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload as Record<string, unknown>
      : {};
    const ownerBound = required || saved.individualOwnerReview === true || "commentBinding" in saved;
    return !ownerBound || isDeepStrictEqual(saved.commentBinding, expected);
  }

  private auditMetadata(platform: string, kind: string, triage: string) {
    return {
      platform,
      kind,
      triage,
      autoRulesEnabled: false,
      publishes: false,
      externalWrites: false,
      sends: false
    };
  }

  private async listOn(
    db: InboxDb,
    artistId: string,
    category: ReturnType<typeof parseSocialInboxCategory>,
    ctx?: { voiceKey: SocialInboxList["voiceKey"] }
  ): Promise<SocialInboxList> {
    const voice = ctx ?? await this.context(db, artistId);
    const rows = await db.socialInboxItem.findMany({
      where: { artistId },
      orderBy: [{ receivedAt: "desc" }, { id: "asc" }],
      take: SOCIAL_INBOX_FETCH_CAP + 1,
      include: { replies: { orderBy: [{ createdAt: "desc" }, { id: "asc" }] } }
    });
    const more = rows.length > SOCIAL_INBOX_FETCH_CAP;
    const byId = new Map(rows.slice(0, SOCIAL_INBOX_FETCH_CAP).map(row => [row.id, row]));
    const list = presentSocialInboxList({
      artistId,
      voiceKey: voice.voiceKey,
      category,
      items: [...byId.values()].flatMap(row => presentSocialInboxItem(row) ?? []),
      truncated: more
    });
    // Look up only the visible items, in one band-scoped read. Never infer delivery
    // or a valid local approval from a source key alone.
    const saved = await this.replyApprovals(db, artistId,
      list.items.flatMap(item => byId.get(item.id)!.replies.map(reply => reply.id)));
    for (const item of list.items) {
      const draft = item.draft;
      if (!draft || draft.status === "failed" || draft.status === "sent") continue;
      if (draft.status === "pending_approval" && !draft.ownerReviewOnly) continue;
      const row = byId.get(item.id)!;
      const raw = row.replies.find(reply => reply.id === draft.id)!;
      const approval = saved.get(socialInboxReplySourceKey(draft.id));
      if (draft.status === "approved" && approval && draft.approvalRequestId === approval.id) {
        const receipt = this.replyReceipt(approval, artistId, draft.id, item.id);
        if (receipt === "local" && !raw.sentExternalId
          && this.matchesCommentBinding(approval.payload, commentApprovalBinding(row, raw), item.kind === "comment")) continue;
        if (receipt === "simulated" && item.kind === "dm" && raw.sentExternalId === `simulated:${draft.id}`) {
          draft.statusLabel = "Simulated reply";
          continue;
        }
      }
      if (draft.status === "approved" || draft.approvalRequestId
        || row.replies.some(reply => saved.has(socialInboxReplySourceKey(reply.id)))) {
        draft.status = "needs_check";
        draft.statusLabel = "Check approval";
      }
    }
    return list;
  }

  /** Recompute the local draft current rules would write for this recorded item. */
  private currentLocalDraft(item: InboxSource, ctx: InboxContext, authorOptedOut: boolean) {
    return draftSocialInboxReply({
      voice: ctx.voiceKey,
      triage: classifySocialInbox(item.body),
      platform: item.platform,
      message: item.body,
      confirmedFacts: ctx.facts,
      excludeNames: [ctx.name, "Jeff", "BandDuder"],
      authorOptedOut
    });
  }

  /** A later comment or DM can hold every earlier reply by that author on this platform. */
  private async authorOptOutCheck(db: InboxDb, artistId: string, platforms: SocialPlatform[]) {
    const rows = await db.socialInboxItem.findMany({
      where: { artistId, platform: { in: [...new Set(platforms)] } },
      select: { id: true, platform: true, body: true, authorLabel: true }
    });
    const stops = rows.filter(row => socialInboxOptedOut(row.body));
    return (item: InboxSource) => stops.some(row =>
      row.id !== item.id && row.platform === item.platform && socialInboxSameAuthor(row.authorLabel, item.authorLabel)
    );
  }

  private async recordedAuthorOptedOut(db: InboxDb, artistId: string, item: InboxSource) {
    const optedOut = await this.authorOptOutCheck(db, artistId, [item.platform]);
    return optedOut(item);
  }

  /** Call after the recorded-author opt-out check. Owner edits keep their own wording. */
  private async staleUneditedDraft(
    db: InboxDb,
    artistId: string,
    row: InboxSource & { ownerReviewOnly?: boolean; replies: { id: string; body: string; status: string }[] },
    draftId: string
  ) {
    if (row.ownerReviewOnly) return false;
    const draft = row.replies.find(reply => reply.id === draftId);
    if (!draft) return true;
    const expected = this.currentLocalDraft(row, await this.context(db, artistId), false);
    return draft.body !== expected.body || draft.status !== expected.status;
  }

  private async context(db: InboxDb, artistId: string) {
    const artist = await db.artist.findUnique({ where: { id: artistId }, select: { id: true, name: true } });
    if (!artist || artist.id !== artistId) throw new NotFoundException("Band not found");
    const voice = await db.socialVoiceProfile.findUnique({
      where: { artistId },
      select: { voiceKey: true, confirmedFacts: true }
    });
    return {
      name: artist.name,
      voiceKey: resolveSocialInboxVoice(voice?.voiceKey, artist.name),
      facts: cleanConfirmedFacts(voice?.confirmedFacts)
    };
  }
}
