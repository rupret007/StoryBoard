import { ForbiddenException } from "@nestjs/common";
import {
  inboxTextRejected, isEditableSocialReply, presentSocialInboxItem,
  redactInboxText, scoreAutomationCandidate, socialReplyAutomationFlags, type CommentReview
} from "@storyboard/shared";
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
  if (row.kind !== "comment" || !row.needsReply || row.replies?.length !== 1) return null;
  const [draft] = row.replies;
  if (!draft || !isEditableSocialReply(draft) || draft.status !== "drafted") return null;
  const item = presentSocialInboxItem(row);
  if (!item?.draft || item.manualReminder || item.redacted || redactInboxText(draft.body).redacted
    || !draft.body.trim() || [draft.body, row.authorLabel, row.body].some(inboxTextRejected)) return null;
  const flags = socialReplyAutomationFlags({
    triage: item.triage, body: item.body, willReply: item.draft.willReply, needsJeff: item.draft.needsJeff
  });
  const score = scoreAutomationCandidate({
    channel: "social_replies", text: draft.body, metadata: { inboundText: item.body }
  });
  if (Object.values(flags).some(Boolean) || score.riskLevel === "high") return null;
  return {
    artistId: row.artistId, operatorId, itemId: row.id, draftId: draft.id,
    platform: item.platformLabel, author: row.authorLabel, comment: row.body, reply: draft.body
  };
}

export function matchesCommentReview(current: CommentReview, raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const input = raw as Record<string, unknown>;
  const fields = Object.entries(current);
  return Object.keys(input).length === fields.length && fields.every(([key, value]) => input[key] === value);
}
