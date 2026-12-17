import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  classifySocialInbox,
  cleanConfirmedFacts,
  draftSocialInboxReply,
  parseSocialInboxApproval,
  parseSocialInboxCategory,
  parseSocialInboxIngest,
  presentSocialInboxItem,
  presentSocialInboxList,
  resolveSocialInboxVoice,
  socialInboxApprovalNotice,
  socialInboxLocalExternalId,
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
import { Prisma } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";

type InboxDb = PrismaService["client"] | Prisma.TransactionClient;

const TRIAGE = ["thanks", "question", "booking", "troll", "spam", "unknown"] as const;
const PLATFORMS = ["facebook", "instagram", "youtube", "tiktok"] as const;
const KINDS = ["comment", "dm"] as const;

/**
 * Local inbox triage, reply drafts, and batch approval.
 * Approval writes local ApprovalRequest rows only. Nothing here calls a network or sends a reply.
 * Standing auto-rules stay off.
 */
@Injectable()
export class SocialInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {}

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
          const locked = existing.replies.some((reply) => reply.approvalRequestId != null || reply.status === "approved" || reply.status === "pending_approval" || reply.status === "sent");
          const sameText = existing.body === parsed.body && existing.authorLabel === parsed.authorLabel;
          recordedId = existing.id;
          if (locked || sameText) {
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
              where: { inboxItemId: existing.id, approvalRequestId: null, status: { in: ["drafted", "skipped"] } }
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
        return { ...list, recordedId };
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
        const ctx = await this.context(tx, artistId);
        const item = await tx.socialInboxItem.findFirst({
          where: { id, artistId },
          include: { replies: { orderBy: [{ createdAt: "desc" }, { id: "asc" }] } }
        });
        if (!item || item.artistId !== artistId) throw new NotFoundException("Inbox item not found");
        if (!PLATFORMS.includes(item.platform as typeof PLATFORMS[number]) || !KINDS.includes(item.kind as typeof KINDS[number])) {
          throw new BadRequestException("This inbox item could not be read. Nothing was sent.");
        }
        const locked = item.replies.some((reply) => reply.approvalRequestId != null || reply.status === "approved" || reply.status === "pending_approval" || reply.status === "sent");
        if (locked) throw new ConflictException("This reply is already approved. Nothing was sent.");
        const triage = TRIAGE.includes(item.triage as typeof TRIAGE[number]) ? item.triage as SocialInboxTriage : "unknown";
        const drafted = draftSocialInboxReply({
          voice: ctx.voiceKey,
          triage,
          platform: item.platform as SocialPlatform,
          message: item.body,
          confirmedFacts: ctx.facts,
          excludeNames: [ctx.name, "Jeff", "StoryBoard"]
        });
        const current = item.replies.find((reply) => reply.status === "drafted" || reply.status === "skipped") ?? null;
        const saved = current
          ? await tx.socialReplyDraft.update({
            where: { id: current.id },
            data: { body: drafted.body, status: drafted.status }
          })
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
    now = new Date()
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
        const rows = await tx.socialReplyDraft.findMany({
          where: { id: { in: parsed.draftIds } },
          include: { inboxItem: true }
        });
        const found = new Map(rows.map((row) => [row.id, row]));
        const selected = parsed.draftIds.map((id) => found.get(id));
        if (selected.some((row) => !row || row.inboxItem.artistId !== artistId)) {
          throw new NotFoundException("Reply draft not found");
        }
        const planned = [];
        for (const draft of selected) {
          if (!draft || draft.inboxItem.artistId !== artistId) throw new NotFoundException("Reply draft not found");
          const platform = draft.inboxItem.platform;
          const kind = draft.inboxItem.kind;
          const triage = draft.inboxItem.triage;
          if (!PLATFORMS.includes(platform as typeof PLATFORMS[number]) || !KINDS.includes(kind as typeof KINDS[number]) || !TRIAGE.includes(triage as typeof TRIAGE[number])) {
            throw new BadRequestException("This reply could not be read. Nothing was sent.");
          }
          const willReply = !draft.body.startsWith("No reply.");
          const spec = socialInboxApprovalPayload({
            id: draft.inboxItem.id,
            platform: platform as SocialPlatform,
            kind: kind as SocialInboxKind,
            triage: triage as SocialInboxTriage
          }, { id: draft.id, willReply });
          const existing = await tx.approvalRequest.findUnique({
            where: { artistId_sourceKey: { artistId, sourceKey: spec.sourceKey } }
          });
          if (existing) this.assertLocalReplyApproval(existing, artistId, draft.id, draft.inboxItem.id);
          planned.push({ draft, spec, existing });
        }
        const approvals: { id: string; draftId: string }[] = [];
        let createdCount = 0;
        for (const { draft, spec, existing } of planned) {
          const approval = existing ?? await tx.approvalRequest.create({
            data: {
              artistId,
              title: spec.title,
              status: "approved",
              actionType: spec.actionType,
              payload: spec.payload as Prisma.InputJsonObject,
              sourceKey: spec.sourceKey,
              proposedBy: actor.label,
              approvedBy: actor.label,
              approvedAt: now
            }
          });
          if (!existing) createdCount += 1;
          if (approval.artistId !== artistId) throw new NotFoundException("Reply draft not found");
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
            draftCount: parsed.draftIds.length,
            createdCount,
            approvalCount: approvals.length,
            autoRulesEnabled: false,
            publishes: false,
            externalWrites: false,
            sends: false
          }
        }, tx);
        const list = await this.listOn(tx, artistId, null);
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

  private category(value: unknown) {
    try {
      return parseSocialInboxCategory(value);
    } catch (error) {
      if (error instanceof SocialInboxInputError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  private assertLocalReplyApproval(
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
    if (
      existing.artistId !== artistId ||
      existing.actionType !== SOCIAL_INBOX_APPROVAL_ACTION ||
      existing.status !== "approved" ||
      !existing.approvedAt ||
      existing.executionAttemptedAt ||
      !same
    ) {
      throw new ConflictException("This reply is already tied to different work. Nothing was sent.");
    }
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
    const items = (more ? rows.slice(0, SOCIAL_INBOX_FETCH_CAP) : rows).flatMap((row) => {
      const view = presentSocialInboxItem(row);
      return view && view.artistId === artistId ? [view] : [];
    });
    return presentSocialInboxList({
      artistId,
      voiceKey: voice.voiceKey,
      category,
      items,
      truncated: more
    });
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
