import { quietCandidates } from "./quiet-evidence";
import { loadBandVoiceContext } from "../band-preferences/band-preferences.service";
import { applyBandVoiceToDraft } from "@storyboard/shared";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  isLoggedReplyThread,
  quietNudgeDraft,
  quietNudgeSourceKey,
  type QuietNudgePrepareInput
} from "@storyboard/shared";
import { ApprovalStatus } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { PrismaService } from "../prisma/prisma.service";
import { assertQuietNudgeMailbox, selectedGmailTracking } from "./gmail-reply-tracking";
import { assertReplyVoice, loadReplyVoice } from "./reply-voice.service";
import { assertNotOptedOut, assertRecipientsContactable, assertVenuesContactable } from "./venue-do-not-contact";

type Actor = { actorLabel: string; actorOperatorId: string };

/**
 * Bookings with no recorded reply since a person reported an answer. Listing is read-only.
 * Preparing makes one pending Gmail-draft approval in the band's reply voice;
 * execution only saves a draft.
 */
@Injectable()
export class QuietVenuesService {
  constructor(private readonly prisma: PrismaService, private readonly approvals: ApprovalsService) {}

  /** Read-only. Names, stages and days only; no addresses. */
  async list(artistId: string, now = new Date()) {
    const all = await quietCandidates(this.prisma.client, artistId, now);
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
      const [candidate] = await quietCandidates(tx, artistId, now, opportunityId);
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
          max_nudges: "You already recorded the most follow-ups. Decide by hand.",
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
          quietReplyId: reply.id, quietStage: candidate.stage, answerRevision: candidate.revision,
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
