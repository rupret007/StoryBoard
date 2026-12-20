import { loadBandVoiceContext } from "../band-preferences/band-preferences.service";
import { applyBandVoiceToDraft } from "@storyboard/shared";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  QUIET_NUDGE_PREFIX,
  isLoggedReplyThread,
  parseQuietNudgeSourceKey,
  quietDecision,
  quietNudgeDraft,
  quietNudgeSourceKey,
  type QuietDecision,
  type QuietNudgePrepareInput,
  type QuietStage
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { ApprovalStatus, BookingStage } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { PrismaService } from "../prisma/prisma.service";
import { assertQuietNudgeMailbox, selectedGmailTracking } from "./gmail-reply-tracking";
import { assertReplyVoice, loadReplyVoice } from "./reply-voice.service";
import { assertNotOptedOut, assertRecipientsContactable, assertVenuesContactable, doNotContactVenues } from "./venue-do-not-contact";

type Tx = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };

const QUIET_STAGES = [BookingStage.conversation, BookingStage.offer];
const OPEN_APPROVAL: ApprovalStatus[] = [ApprovalStatus.proposed, ApprovalStatus.pending, ApprovalStatus.approved];
const LIST_LIMIT = 200;

function replyIdOf(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = (payload as { bookingReplyId?: unknown }).bookingReplyId;
  return typeof value === "string" ? value : null;
}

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
  decision: QuietDecision;
};

/**
 * Venues that answered, got our reply, and went quiet. Listing is read-only.
 * Preparing makes one pending Gmail-draft approval in the band's reply voice;
 * nothing is sent until a person approves and runs it.
 */
@Injectable()
export class QuietVenuesService {
  constructor(private readonly prisma: PrismaService, private readonly approvals: ApprovalsService) {}

  private async candidates(db: Tx, artistId: string, now: Date, opportunityId?: string): Promise<Candidate[]> {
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
      where: { artistId, opportunityId: { in: ids } },
      select: {
        id: true, opportunityId: true, recipientId: true, subject: true, providerThreadId: true, receivedAt: true,
        recipient: { select: { contact: { select: { fullName: true, email: true } }, prospect: { select: { name: true } } } }
      },
      orderBy: [{ receivedAt: "desc" }, { id: "asc" }]
    });
    const approvals = await db.approvalRequest.findMany({
      where: {
        artistId, actionType: "outbound_email_batch",
        OR: [{ opportunityId: { in: ids } }, { sourceKey: { startsWith: QUIET_NUDGE_PREFIX } }]
      },
      select: { status: true, payload: true, sourceKey: true, opportunityId: true, executionAttemptedAt: true, updatedAt: true }
    });
    const blocked = await doNotContactVenues(db, artistId, opportunities.map((row) => row.venueId));
    const replyOpportunity = new Map(replies.map((reply) => [reply.id, reply.opportunityId]));
    return opportunities.map((opportunity) => {
      const own = replies.filter((reply) => reply.opportunityId === opportunity.id);
      const latest = own[0] ?? null;
      let lastOurAt: Date | null = null;
      let nudgesSent = 0;
      let nudgeAttempts = 0;
      let openNudge = false;
      for (const approval of approvals) {
        const nudge = parseQuietNudgeSourceKey(approval.sourceKey);
        const forThis = nudge ? nudge.opportunityId === opportunity.id : replyOpportunity.get(replyIdOf(approval.payload) ?? "") === opportunity.id;
        if (!forThis) continue;
        if (nudge) {
          nudgeAttempts += 1;
          if (OPEN_APPROVAL.includes(approval.status)) openNudge = true;
        }
        if (approval.status !== ApprovalStatus.executed) continue;
        if (nudge) nudgesSent += 1;
        const at = approval.executionAttemptedAt ?? approval.updatedAt;
        if (!lastOurAt || at > lastOurAt) lastOurAt = at;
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
        decision
      };
    });
  }

  /** Read-only. Names, stages and days only; no addresses. */
  async list(artistId: string, now = new Date()) {
    const all = await this.candidates(this.prisma.client, artistId, now);
    const voice = await loadReplyVoice(this.prisma.client, artistId);
    const quiet = all.flatMap((row) => row.decision.state === "quiet" ? [{
      opportunityId: row.opportunityId,
      title: row.title,
      venueName: row.venueName,
      stage: row.stage,
      daysQuiet: row.decision.daysQuiet,
      step: row.decision.step,
      lastVenueAt: row.lastVenueAt?.toISOString() ?? null,
      lastOurAt: row.lastOurAt?.toISOString() ?? null
    }] : []);
    quiet.sort((a, b) => b.daysQuiet - a.daysQuiet || a.title.localeCompare(b.title));
    const waiting = all.filter((row) => row.decision.state === "not_quiet" && row.decision.reason === "nudge_waiting").length;
    return { quiet, waiting, voice: voice ? "member" as const : "not_set" as const, generatedAt: now.toISOString() };
  }

  /** One pending Gmail-draft approval for a quiet venue. Refused unless the venue is quiet right now. */
  async prepare(artistId: string, opportunityId: string, input: QuietNudgePrepareInput, actor: Actor, now = new Date()) {
    const createdIds: string[] = [];
    const result = await this.prisma.client.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingOpportunity" WHERE id = ${opportunityId} AND "artistId" = ${artistId} FOR UPDATE`;
      if (!locked.length) throw new NotFoundException("Booking not found");
      const [candidate] = await this.candidates(tx, artistId, now, opportunityId);
      if (!candidate) throw new BadRequestException("Only a booking in conversation or offer can get a follow-up.");
      const decision = candidate.decision;
      if (decision.state !== "quiet") {
        const why: Record<string, string> = {
          stage: "Only a booking in conversation or offer can get a follow-up.",
          do_not_contact: `${candidate.venueName} is marked do not contact. Nothing was prepared.`,
          never_wrote: "This venue has not written back yet. Use the pitch follow-ups instead.",
          we_owe_them: "The venue wrote last. Answer them in Needs you instead.",
          too_soon: "It is too soon to follow up.",
          nudge_waiting: "A follow-up to this venue is already waiting in Approvals.",
          max_nudges: "This venue already got the most follow-ups. Decide by hand.",
          no_email: "The venue has no contact email. Add one first."
        };
        throw (decision.reason === "nudge_waiting" ? new ConflictException(why.nudge_waiting) : new BadRequestException(why[decision.reason]));
      }
      const reply = candidate.reply;
      await assertQuietNudgeMailbox(tx, artistId, opportunityId, await selectedGmailTracking(tx, artistId, actor.actorOperatorId),
        reply && !isLoggedReplyThread(reply.providerThreadId) ? reply.providerThreadId : undefined);
      if (!reply?.email) throw new BadRequestException("The venue has no contact email. Add one first.");
      await assertVenuesContactable(tx, artistId, [candidate.venueId]);
      await assertRecipientsContactable(tx, artistId, [reply.recipientId]);
      await assertNotOptedOut(tx, artistId, [reply.email], "Nothing was prepared.");
      const voice = await loadReplyVoice(tx, artistId);
      if (!voice) throw new BadRequestException("Set who signs replies first. Follow-ups go out in a band member's voice.");
      const written = input.subject && input.body ? { subject: input.subject, body: input.body } : null;
      const draft = written ?? applyBandVoiceToDraft(quietNudgeDraft({
        seed: `${candidate.opportunityId}:${decision.step}`, stage: candidate.stage, step: decision.step,
        contactName: reply.contactName, venueName: candidate.venueName, subject: reply.subject,
        signerName: voice.signerName, signOff: voice.signOff, tone: voice.tone
      }), await loadBandVoiceContext(tx, artistId), { preserveSubject: true });
      assertReplyVoice(draft.body);
      const [approval] = await this.approvals.createMany(artistId, [{
        title: `Follow up with ${candidate.venueName}`,
        actionType: "outbound_email_batch",
        payload: {
          drafts: [{ message: { to: reply.email, subject: draft.subject, body: draft.body, ...(isLoggedReplyThread(reply.providerThreadId) ? {} : { threadId: reply.providerThreadId }) } }],
          quietNudgeFor: candidate.opportunityId,
          step: decision.step
        },
        opportunityId: candidate.opportunityId,
        sourceKey: quietNudgeSourceKey(candidate.opportunityId, candidate.nudgeAttempts + 1),
        proposedBy: actor.actorLabel,
        status: ApprovalStatus.pending,
        actorOperatorId: actor.actorOperatorId
      }], { tx, collectCreatedIds: createdIds });
      if (!approval) throw new ConflictException("The follow-up could not be prepared. Nothing was sent.");
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "BookingOpportunity", aggregateId: candidate.opportunityId, action: "booking.quiet_nudge_prepared",
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
          metadata: { approvalId: approval.id, step: decision.step, daysQuiet: decision.daysQuiet, written: Boolean(written) }
        }
      });
      return { approval: { id: approval.id, status: approval.status }, preview: draft, step: decision.step };
    });
    this.approvals.notifyCreatedApprovals(artistId, createdIds);
    return result;
  }
}
