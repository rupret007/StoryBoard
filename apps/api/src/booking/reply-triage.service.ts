import { answerEvidence, answerSelect, checkReplyDraft, lockReply, replyOrder, replyScope } from "./reply-evidence";
import { loadBandVoiceContext } from "../band-preferences/band-preferences.service";
import { applyBandVoiceToDraft } from "@storyboard/shared";
import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { currentRequestIsDevBypass } from "../auth/dev-login-guard";
import {
  isLoggedReplyThread,
  buildReplyTriage,
  lintReplyVoice,
  readReplyIntent,
  routeTriageItem,
  replyCanBeAnswered,
  replyStarterDraft,
  triageAgentReply,
  triageCampaignReply,
  type ReplyTriageItem,
  type ReplyTriageQueue
} from "@storyboard/shared";
import { ApprovalStatus } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { AdapterRegistryResolver } from "../integrations/adapter-registry.resolver";
import { PrismaService } from "../prisma/prisma.service";
import { assertReplyVoice, humanReplyDraft, loadReplyVoice } from "./reply-voice.service";
import { assertNotOptedOut, assertRecipientsContactable, assertVenuesContactable } from "./venue-do-not-contact";

/** Rows read per source. Older replies are long settled; the queue stays bounded. */
const READ_LIMIT = 500;
const snippetOf = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, 280);

export type ReplyMailbox = {
  /** "real" reads Gmail; "mock" is the simulated mailbox used in dev and tests. */
  mode: "real" | "mock";
  syncEnabled: boolean;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
};

export type ReplyTriageResponse = ReplyTriageQueue & { mailbox: ReplyMailbox; generatedAt: string };

@Injectable()
export class ReplyTriageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
    private readonly registry: AdapterRegistryResolver
  ) {}

  /** Read recorded work for both reply sources. No mailbox or provider lookup. */
  async items(artistId: string): Promise<ReplyTriageItem[]> {
    const db = this.prisma.client;
    const [campaignReplies, agentReplies] = await Promise.all([
      db.bookingReply.findMany({
        where: replyScope(artistId),
        select: {
          ...answerSelect, intent: true, processingStatus: true, proposedDate: true, subject: true, snippet: true, summary: true, receivedAt: true, fromName: true,
          confidence: true, analysisMode: true
        },
        orderBy: replyOrder,
        take: READ_LIMIT
      }),
      db.bookingAgentReply.findMany({
        where: { artistId },
        select: { id: true, classification: true, status: true, escalated: true, confidence: true, subject: true, snippet: true, receivedAt: true, createdAt: true, fromEmail: true, action: { select: { prospectId: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: READ_LIMIT
      })
    ]);
    const answers = await answerEvidence(db, artistId, campaignReplies);
    const prospectIds = [...new Set(agentReplies.map((reply) => reply.action?.prospectId).filter((id): id is string => Boolean(id)))];
    const prospects = new Map(
      (prospectIds.length
        ? await db.bookingProspect.findMany({ where: { artistId, id: { in: prospectIds } }, select: { id: true, name: true } })
        : []
      ).map((prospect) => [prospect.id, prospect.name])
    );

    return [
      // Earlier questions remain in the inbox history. Only the current one needs a decision.
      ...campaignReplies.filter(reply => answers.get(reply.id)?.view.state !== "newer").map((reply) => {
        const { view } = answers.get(reply.id)!;
        const decision = triageCampaignReply({
          id: reply.id, intent: reply.intent, processingStatus: reply.processingStatus,
          answer: view.state === "waiting" ? "waiting" : view.state === "answered" ? "answered" : "none", proposedDate: reply.proposedDate
        });
        const read = readReplyIntent({
          source: "campaign", stored: reply.intent, confidence: reply.confidence,
          setByPerson: reply.analysisMode === "logged", text: reply.snippet ?? ""
        });
        const item = routeTriageItem({
          ...decision,
          source: "campaign" as const,
          id: reply.id,
          from: reply.recipient.prospect.name,
          subject: reply.subject ?? "",
          snippet: snippetOf(reply.summary ?? reply.snippet),
          receivedAt: reply.receivedAt.toISOString(),
          href: `/booking-inbox#reply-${reply.id}`,
          canPrepareReply: decision.state === "needs_you" && replyCanBeAnswered(decision.category)
        }, read);
        // Uncertain intent must not erase a warning about an existing draft.
        if (view.state === "automatic") return { ...item, state: "handled" as const, canPrepareReply: false, nextStep: view.next };
        if (view.state === "none" || view.state === "answered" || view.state === "waiting" || reply.processingStatus === "archived") return item;
        return { ...item, state: "needs_you" as const, canPrepareReply: false, nextStep: view.next };
      }),
      ...agentReplies.map((reply) => {
        const decision = triageAgentReply({ id: reply.id, classification: reply.classification, status: reply.status, escalated: reply.escalated });
        const read = readReplyIntent({
          source: "agent", stored: reply.classification, confidence: reply.confidence, setByPerson: false, text: reply.snippet
        });
        return routeTriageItem({
          ...decision,
          source: "agent" as const,
          id: reply.id,
          from: (reply.action?.prospectId && prospects.get(reply.action.prospectId)) || reply.fromEmail,
          subject: reply.subject,
          snippet: snippetOf(reply.snippet),
          receivedAt: (reply.receivedAt ?? reply.createdAt).toISOString(),
          href: "/booking-agent?tab=replies",
          canPrepareReply: false
        }, read);
      })
    ];
  }

  /** Read-only. Both reply sources in one queue. */
  async queue(artistId: string, now = new Date()): Promise<ReplyTriageResponse> {
    const [items, settings, adapters] = await Promise.all([
      this.items(artistId),
      this.prisma.client.artistBookingReplySettings.findUnique({
        where: { artistId }, select: { syncEnabled: true, lastSyncedAt: true, lastSyncError: true }
      }),
      currentRequestIsDevBypass()
        ? this.registry.resolveForDisplay(artistId).then((display) => display.registry)
        : this.registry.resolveForArtist(artistId)
    ]);
    return {
      ...buildReplyTriage(items),
      mailbox: {
        mode: adapters.gmail.mode === "real" ? "real" : "mock",
        syncEnabled: settings?.syncEnabled ?? false,
        lastSyncedAt: settings?.lastSyncedAt?.toISOString() ?? null,
        lastSyncError: settings?.lastSyncError ?? null
      },
      generatedAt: now.toISOString()
    };
  }

  /**
   * Prepare an answer to a pitch-campaign reply as a pending Gmail-draft
   * approval in the same thread. Never sends; a person approves and runs it.
   * One open answer per reply.
   */
  async prepareReply(
    artistId: string,
    replyId: string,
    input: { subject?: string | undefined; body?: string | undefined },
    actorLabel: string,
    actorOperatorId: string | null
  ) {
    const createdIds: string[] = [];
    const result = await this.prisma.client.$transaction(async (tx) => {
      await lockReply(tx, artistId, replyId);
      const reply = await tx.bookingReply.findFirstOrThrow({
        where: { id: replyId, artistId },
        include: { recipient: { include: { contact: true, prospect: true, campaign: { select: { artistId: true } } } } }
      });
      await checkReplyDraft(tx, artistId, reply);
      const decision = triageCampaignReply({
        id: reply.id, intent: reply.intent, processingStatus: reply.processingStatus, answer: "none", proposedDate: reply.proposedDate
      });
      if (decision.state !== "needs_you") {
        throw new BadRequestException("This reply is already handled. Mark it unread to answer it.");
      }
      const to = reply.recipient.contact?.email;
      if (!to) throw new BadRequestException("The venue has no contact email. Add one first.");
      await assertRecipientsContactable(tx, artistId, [reply.recipientId]);
      await assertNotOptedOut(tx, artistId, [to], "Nothing was prepared.");
      if (reply.opportunityId) {
        const opportunity = await tx.bookingOpportunity.findFirst({ where: { id: reply.opportunityId, artistId }, select: { venueId: true } });
        await assertVenuesContactable(tx, artistId, [opportunity?.venueId]);
      }
      const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true } });
      const voice = await loadReplyVoice(tx, artistId);
      const written = input.subject && input.body ? { subject: input.subject, body: input.body } : null;
      // A reply the read is not sure about, or an unclear one, gets no suggested answer: a person writes it.
      const read = readReplyIntent({
        source: "campaign", stored: reply.intent, confidence: reply.confidence,
        setByPerson: reply.analysisMode === "logged", text: reply.snippet ?? ""
      });
      if (!written && (read.route === "owner" || decision.category === "unknown")) {
        throw new BadRequestException(`Not sure enough to suggest an answer. ${read.reasons.join(" ")} Write your answer, then prepare it.`);
      }
      const stored = reply.suggestedReplySubject && reply.suggestedReplyBody
        ? { subject: reply.suggestedReplySubject, body: reply.suggestedReplyBody }
        : null;
      // With a reply voice set, answers are written the way the signing member
      // writes. A stored suggestion is only used when it already reads human.
      const human = voice
        ? humanReplyDraft({
          seed: reply.id, category: decision.category, contactName: reply.recipient.contact?.fullName ?? null,
          venueName: reply.recipient.prospect.name, subject: reply.subject, proposedDate: reply.proposedDate,
          timeZone: voice.timeZone, signerName: voice.signerName, signOff: voice.signOff, tone: voice.tone
        })
        : null;
      const selected = written
        ?? (voice ? (stored && !lintReplyVoice(stored.body).length ? stored : human) : stored)
        ?? replyStarterDraft(decision.category, { contactName: reply.recipient.contact?.fullName ?? null, artistName: artist.name, subject: reply.subject });
      if (!selected) throw new BadRequestException("There is no starter answer for this kind of reply. Write one first.");
      // Preserve the thread subject and previously saved copy. Stored suggestions
      // already went through the band's settings when they were generated.
      const draft = written || selected === stored ? selected : {
        subject: selected.subject,
        body: applyBandVoiceToDraft({ body: selected.body }, await loadBandVoiceContext(tx, artistId)).body
      };
      // Anything a person wrote, and every reply-voice draft, must read human
      // before it can wait for approval. The older band-signed starter is
      // unchanged until an owner sets who signs replies.
      if (written || voice) assertReplyVoice(draft.body);
      const voiceFlags = lintReplyVoice(draft.body);
      const [approval] = await this.approvals.createMany(artistId, [{
        title: `Draft reply to ${reply.recipient.prospect.name}`,
        actionType: "outbound_email_batch",
        payload: { drafts: [{ message: { to, subject: draft.subject, body: draft.body, ...(isLoggedReplyThread(reply.providerThreadId) ? {} : { threadId: reply.providerThreadId }) } }], bookingReplyId: reply.id, ...(voiceFlags.length ? { voiceFlags } : {}) },
        opportunityId: reply.opportunityId,
        proposedBy: actorLabel,
        status: ApprovalStatus.pending,
        actorOperatorId
      }], { tx, collectCreatedIds: createdIds });
      if (!approval) throw new ConflictException("The reply could not be prepared. Nothing was sent.");
      await tx.auditEvent.create({
        data: {
          artistId, aggregateType: "BookingReply", aggregateId: reply.id, action: "booking_reply.answer_prepared",
          actorLabel, actorOperatorId, metadata: { approvalId: approval.id, category: decision.category, voice: voice ? "member" : "band_starter", voiceFlags: voiceFlags.map((flag) => flag.code) }
        }
      });
      return { approval, preview: { subject: draft.subject, body: draft.body }, voice: voice ? "member" as const : "not_set" as const, voiceFlags };
    });
    this.approvals.notifyCreatedApprovals(artistId, createdIds);
    return result;
  }
}
