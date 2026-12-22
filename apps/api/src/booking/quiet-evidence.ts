import { ConflictException } from "@nestjs/common";
import { isLoggedReplyThread, parseQuietNudgeSourceKey, quietDecision, QUIET_NUDGE_PREFIX, type QuietDecision, type QuietStage } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { BookingStage } from "../generated/prisma/enums";
import { answerSelect, contactAddress, draftState, lockReply, replyOrder, replyAfter, replyScope, reportsOf } from "./reply-evidence";
import { assertNotOptedOut, assertRecipientsContactable, assertVenuesContactable, doNotContactVenues } from "./venue-do-not-contact";

type Tx = Prisma.TransactionClient;
const QUIET_STAGES = [BookingStage.conversation, BookingStage.offer];
const LIST_LIMIT = 200;

type Candidate = {
  opportunityId: string;
  title: string;
  stage: QuietStage;
  venueId: string | null;
  venueName: string;
  reply: { id: string; recipientId: string; subject: string | null; providerThreadId: string; contactName: string | null; email: string | null } | null;
  lastVenueAt: Date | null;
  lastOurAt: Date | null;
  nudgesSent: number;
  nudgeAttempts: number;
  revision: string | null;
  decision: QuietDecision;
};

export async function quietCandidates(db: Tx, artistId: string, now: Date, opportunityId?: string, excludeApproval?: string): Promise<Candidate[]> {
  const opportunities = await db.bookingOpportunity.findMany({
    where: { artistId, stage: { in: QUIET_STAGES }, ...(opportunityId ? { id: opportunityId } : {}) },
    select: { id: true, title: true, stage: true, venueId: true, venue: { select: { name: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: LIST_LIMIT
  });
  if (!opportunities.length) return [];
  const ids = opportunities.map((row) => row.id);
  // Sequential: this runs inside the prepare transaction, which is one connection.
  const replies = await db.bookingReply.findMany({
    where: { ...replyScope(artistId), opportunityId: { in: ids } },
    select: {
      ...answerSelect, subject: true
    },
    orderBy: replyOrder
  });
  const approvals = await db.approvalRequest.findMany({
    where: {
      artistId, actionType: "outbound_email_batch",
      sourceKey: { startsWith: QUIET_NUDGE_PREFIX }
    },
    select: { id: true, createdAt: true, status: true, executionState: true, executionAttemptedAt: true,
      payload: true, sourceKey: true, reconciliations: {
        where: { artistId, resolutionKey: "terminal" }, select: { outcome: true }, take: 1
      }
    }
  });
  const blocked = await doNotContactVenues(db, artistId, opportunities.map((row) => row.venueId));
  return opportunities.map((opportunity) => {
    const own = replies.filter((reply) => reply.opportunityId === opportunity.id);
    const latest = own[0] ?? null;
    const stored = latest && reportsOf(latest);
    // Reports belong to one inbound. Never transfer an answer to another date or thread.
    const ambiguous = latest && own.some(other => other.id !== latest.id && !replyAfter(latest, other));
    const last = latest?.intent !== "out_of_office" && !stored?.invalid && !ambiguous ? stored?.reports.at(-1) : null;
    const lastOurAt = last ? new Date(last.at) : null;
    const nudgesSent = own.reduce((n, reply) => n + Math.max(0, reportsOf(reply).reports.length - 1), 0);
    const counted = new Set(own.flatMap(r => reportsOf(r).reports.map(item => item.draft)));
    let nudgeAttempts = 0;
    let openNudge = false;
    for (const approval of approvals) {
      const nudge = parseQuietNudgeSourceKey(approval.sourceKey);
      if (nudge?.opportunityId !== opportunity.id) continue;
      nudgeAttempts = Math.max(nudgeAttempts, nudge.step);
      const payload = approval.payload;
      const replyId = payload && typeof payload === "object" && !Array.isArray(payload) ? payload.quietReplyId : null;
      // Older versions saved no message link. A question received later starts its own clock.
      if (replyId ? replyId !== latest?.id : latest && approval.createdAt < latest.receivedAt) continue;
      if (approval.id === excludeApproval || counted.has(approval.id)) continue;
      if (draftState({ ...approval, resolution: approval.reconciliations[0]?.outcome ?? null })) openNudge = true;
    }
    const decision = quietDecision({
      stage: opportunity.stage,
      lastVenueAt: latest?.receivedAt ?? null,
      lastOurAt,
      nudgesSent,
      openNudge,
      doNotContact: Boolean(opportunity.venueId && blocked.has(opportunity.venueId)),
      hasEmail: Boolean(latest?.recipient.contact?.email)
    }, now);
    return {
      opportunityId: opportunity.id,
      title: opportunity.title,
      stage: opportunity.stage as QuietStage,
      venueId: opportunity.venueId,
      venueName: opportunity.venue?.name ?? latest?.recipient.prospect.name ?? opportunity.title,
      reply: latest ? {
        id: latest.id, recipientId: latest.recipientId, subject: latest.subject, providerThreadId: latest.providerThreadId,
        contactName: latest.recipient.contact?.fullName ?? null, email: latest.recipient.contact?.email ?? null
      } : null,
      lastVenueAt: latest?.receivedAt ?? null,
      lastOurAt,
      nudgesSent,
      nudgeAttempts,
      revision: stored?.revision ?? null,
      decision
    };
  });
}

/** Recheck the current conversation inside the approval claim. A stale draft must never reach Gmail. */
export async function assertQuietDraftCurrent(
  tx: Tx, artistId: string, approvalId: string, opportunityId: string, payload: Record<string, unknown>,
  messages: { to: string; threadId?: string | undefined }[], now: Date
) {
  const stale = () => new ConflictException("The booking or answer changed. Check the latest reply before following up.");
  if (typeof payload.quietReplyId !== "string" || messages.length !== 1) throw stale();
  await tx.$queryRaw`SELECT id FROM "BookingOpportunity" WHERE id = ${opportunityId} AND "artistId" = ${artistId} FOR UPDATE`;
  await lockReply(tx, artistId, payload.quietReplyId);
  const [current] = await quietCandidates(tx, artistId, now, opportunityId, approvalId);
  const reply = current?.reply;
  if (!current || !reply?.email || current.decision.state !== "quiet" || current.decision.step !== payload.step ||
      current.stage !== payload.quietStage || current.revision !== payload.answerRevision ||
      reply.id !== payload.quietReplyId || !messages[0] || contactAddress(reply.email) !== contactAddress(messages[0].to) ||
      (isLoggedReplyThread(reply.providerThreadId) ? undefined : reply.providerThreadId) !== messages[0].threadId) throw stale();
  await assertVenuesContactable(tx, artistId, [current.venueId], "Nothing was sent.");
  await assertRecipientsContactable(tx, artistId, [reply.recipientId], "Nothing was sent.");
  await assertNotOptedOut(tx, artistId, [reply.email], "Nothing was sent.");
}
