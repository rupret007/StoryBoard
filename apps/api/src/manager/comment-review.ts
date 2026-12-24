import { createHash } from "node:crypto";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import {
  mergeWorkflowNotifyPrefs, SOCIAL_INBOX_FETCH_CAP, type CommentAlerts,
  inboxTextRejected, isAmbiguousReply, isEditableSocialReply, presentSocialInboxItem,
  redactInboxText, socialInboxOptedOut, socialInboxReplySourceKey, type CommentReview
} from "@storyboard/shared";
import type { PrismaService } from "../prisma/prisma.service";
import type { Prisma } from "../generated/prisma/client";

type RecordedComment = Parameters<typeof presentSocialInboxItem>[0];

export async function requireReviewOwner(tx: Prisma.TransactionClient, artistId: string, operatorId: string) {
  const [member] = await tx.$queryRaw<{ role: string; workflowNotifyPrefs: unknown }[]>`
    SELECT role, "workflowNotifyPrefs" FROM "ArtistMembership"
    WHERE "artistId" = ${artistId} AND "operatorId" = ${operatorId} FOR SHARE`;
  if (member?.role !== "owner") throw new ForbiddenException("Only a current band owner can review this reply.");
  return member;
}

/** Never guess which reply was intended or offer internal instructions as copy. */
export function reviewableComment(row: RecordedComment, operatorId: string): CommentReview | null {
  if (row.kind !== "comment" || row.replies?.length !== 1) return null;
  const [draft] = row.replies;
  if (!draft || draft.approvalRequestId !== null) return null;
  // After the owner has already decided, a later redraft is skip-only. The source changed.
  if (row.ownerReviewOnly && draft.status === "drafted") return null;
  const edited = row.ownerReviewOnly && draft.status === "pending_approval";
  if (!edited && (!isEditableSocialReply(draft) || draft.status !== "drafted")) return null;
  const item = presentSocialInboxItem(row);
  if (!item?.draft || item.manualReminder || item.redacted || redactInboxText(draft.body).redacted
    || !draft.body.trim() || [draft.body, row.authorLabel, row.body].some(inboxTextRejected)) return null;
  // Auto holds a bare "stop". Owner review uses the inbox opt-out, so "Don't stop believing" stays reviewable.
  if (socialInboxOptedOut(item.body) || !item.draft.willReply
    || item.triage === "troll" || item.triage === "spam") return null;
  // Keep a priced answer reviewable. Block only unclear wording or a payment promise.
  if (isAmbiguousReply(draft.body) || /\b(?:pay us|we(?:['’]ll| will) pay|send (?:you )?(?:payment|money))\b/i.test(draft.body)) {
    return null;
  }
  return {
    artistId: row.artistId, operatorId, itemId: row.id, draftId: draft.id,
    platform: item.platformLabel, author: row.authorLabel, comment: row.body, reply: draft.body
  };
}

/** Replay one saved owner decision against the current recorded wording. */
export function approvedOwnerReview(row: RecordedComment, operatorId: string): CommentReview | null {
  if (row.kind !== "comment" || row.replies?.length !== 1) return null;
  const [draft] = row.replies;
  if (!draft || draft.status !== "approved" || !draft.approvalRequestId) return null;
  const item = presentSocialInboxItem(row);
  if (!item?.draft || item.manualReminder || item.redacted || redactInboxText(draft.body).redacted
    || !draft.body.trim() || [draft.body, row.authorLabel, row.body].some(inboxTextRejected)) return null;
  return {
    artistId: row.artistId, operatorId, itemId: row.id, draftId: draft.id,
    platform: item.platformLabel, author: row.authorLabel, comment: row.body, reply: draft.body
  };
}

/** A changed source can require human follow-up. Never turn its internal note into reply copy. */
export function ownerDecision(row: RecordedComment, operatorId: string): CommentReview | null {
  const ready = reviewableComment(row, operatorId);
  if (ready) return ready;
  if (row.kind !== "comment" || row.replies?.length !== 1) return null;
  const [draft] = row.replies;
  const item = presentSocialInboxItem(row);
  if (!draft || draft.status !== "drafted" || draft.approvalRequestId !== null ||
      !item || item.manualReminder || item.redacted || [row.authorLabel, row.body].some(inboxTextRejected)) return null;
  // After the owner has already decided, a later redraft is skip-only. The source changed.
  // A leftover reply on a comment that now asks to stop, or now reads as spam or a troll, is also skip-only.
  const leftoverHold = Boolean(item.draft?.willReply) && (
    socialInboxOptedOut(item.body) || item.triage === "spam" || item.triage === "troll"
  );
  if (!row.ownerReviewOnly && !leftoverHold) return null;
  return {
    artistId: row.artistId, operatorId, itemId: row.id, draftId: draft.id,
    platform: item.platformLabel, author: row.authorLabel, comment: row.body, reply: "", skipOnly: true
  };
}

export function matchesCommentReview(current: CommentReview, raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const input = raw as Record<string, unknown>;
  const fields = Object.entries(current);
  return Object.keys(input).length === fields.length && fields.every(([key, value]) => input[key] === value);
}

/**
 * Durable evidence of the exact local wording an owner approved. Hash only, because
 * approval payloads are readable by viewers. The recorded externalId can be a local
 * placeholder, so it is left out. This proves no provider identity or delivery.
 */
export function commentApprovalBinding(
  item: { id: string; artistId: string; platform: string; kind: string; authorLabel: string; body: string },
  draft: { id: string; body: string }
) {
  const version = "comment_review_binding_v1";
  const content = JSON.stringify([
    version, item.artistId, item.id, draft.id, item.platform, item.kind, item.authorLabel, item.body, draft.body
  ]);
  return { version, sha256: createHash("sha256").update(content).digest("hex") };
}

/** The source key still closes a draft if its approval link has been lost. */
export async function savedReplyKeys(db: Prisma.TransactionClient, artistId: string, draftIds: string[]) {
  if (!draftIds.length) return new Set<string>();
  const rows = await db.approvalRequest.findMany({
    where: { artistId, sourceKey: { in: draftIds.map(socialInboxReplySourceKey) } },
    select: { sourceKey: true }
  });
  return new Set(rows.map(row => row.sourceKey));
}

export function readCommentAlerts(db: PrismaService["client"], artistId: string, operatorId: string): Promise<CommentAlerts> {
  return db.$transaction(async (tx) => {
    const member = await requireReviewOwner(tx, artistId, operatorId);
    if (!mergeWorkflowNotifyPrefs(member.workflowNotifyPrefs).approvals.inApp) {
      return { artistId, reviews: [], truncated: false };
    }
    const rows = await tx.socialInboxItem.findMany({
      where: {
        artistId, kind: "comment",
        OR: [
          { replies: { some: { status: "drafted", approvalRequestId: null } } },
          { ownerReviewOnly: true, replies: { some: { status: "pending_approval", approvalRequestId: null } } }
        ]
      },
      orderBy: [{ receivedAt: "desc" }, { id: "asc" }],
      take: SOCIAL_INBOX_FETCH_CAP + 1,
      include: { replies: { take: 2 } }
    });
    const candidates = rows.slice(0, SOCIAL_INBOX_FETCH_CAP).flatMap(row => {
      const candidate = ownerDecision(row, operatorId);
      return candidate ? [{ draftId: candidate.draftId, platform: candidate.platform }] : [];
    });
    const saved = await savedReplyKeys(tx, artistId, candidates.map(row => row.draftId));
    const reviews = candidates.filter(row => !saved.has(socialInboxReplySourceKey(row.draftId)));
    return { artistId, reviews, truncated: rows.length > SOCIAL_INBOX_FETCH_CAP };
  });
}

export function parseCommentChange(input: unknown) {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const { action, review, reply } = input as Record<string, unknown>;
    const keys = Object.keys(input);
    if (action === "skip" && keys.length === 2 && keys.includes("review")) {
      return { action, review } as const;
    }
    if (action === "edit" && keys.length === 3 && keys.includes("review") && typeof reply === "string"
      && reply.length <= 1000 && reply.trim() === reply && reply.length > 0
      && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(reply.replaceAll("\n", ""))) {
      return { action, review, reply } as const;
    }
  }
  throw new BadRequestException("Choose Skip or enter a reply of up to 1,000 characters.");
}
