import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  DEAL_ACCEPTED_TASKS,
  DEAL_DEPOSIT_TASK,
  DEAL_REVIEW_TASKS,
  OPEN_DEAL_STATUSES,
  dealAcceptDraft,
  dealAcceptTerms,
  dealCounterDraft,
  dealDay,
  dealNextStep,
  dealTaskKey,
  isLoggedReplyThread,
  LOGGED_REPLY_THREAD_PREFIX,
  isOpenDealStatus,
  OFFER_TRAVEL_CATEGORY,
  offerChecks,
  offerNet,
  gmailThreadUrl,
  resolveRecordProvenance,
  venueDoNotContactRefusal,
  type CampaignReplyRead,
  type DealAcceptInput,
  type DealCounter,
  type DealCounterInput,
  type DealStartInput,
  type DealTerms
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { ApprovalStatus, BookingStage, DealStatus, TaskStatus } from "../generated/prisma/enums";
import { ApprovalsService } from "../approvals/approvals.service";
import { eventLocalDate } from "../operations/member-unavailability";
import { prepareShowPromotionIfReady } from "../operations/prepare-show-promotion";
import { AuditService } from "../audit/audit.service";
import { isAbortedSerialization, saveShowOnce } from "../lib/aborted-serialization";
import { PrismaService } from "../prisma/prisma.service";
import { answerSelect, assertLatest, contactAddress, replyAfter, replyScope } from "./reply-evidence";
import { bandRulesFromRow } from "./band-rules.service";
import { releaseBookingHold } from "./booking-holds.service";
import { BOOKING_REPLAY, BookingOpportunitiesService } from "./booking-opportunities.service";
import { applyStageSignal, type StageSignalActor } from "./stage-automation";
import { assertVenuesContactable, doNotContactVenues } from "./venue-do-not-contact";

type Actor = { actorLabel: string; actorOperatorId: string };
type Tx = Prisma.TransactionClient;

const OPEN_APPROVAL: ApprovalStatus[] = [ApprovalStatus.proposed, ApprovalStatus.pending, ApprovalStatus.approved];
const DAY_MS = 86_400_000;
/** Accepted deals stay on the list this long so the band sees what just got booked. */
const RECENT_ACCEPTED_DAYS = 30;

type MemoSnapshot = {
  source?: "reply" | "opportunity" | "tracked_reply" | "accept" | "counter" | "pass";
  replyId?: string | null;
  counter?: DealCounter | null;
  /** A newer offer retired the waiting counter. Older counter memos no longer apply. */
  counterSuperseded?: boolean;
  /** Venue wording kept for review. This is not the accepted contract text. */
  materialConditions?: string | null;
};

type OfferReply = {
  id: string;
  recipientId: string;
  receivedAt: Date;
  fromName: string | null;
  proposedDate: Date | null;
  proposedFeeMinor: number | null;
  proposedCurrency: string | null;
  materialConditions: string | null;
};

const TRACKED_OFFER_TASKS = [
  ["confirm_date", "Confirm the show date", 1],
  ["deposit_terms", "Confirm whether a deposit is due", 2],
  ...DEAL_ACCEPTED_TASKS,
  ["w9", "Check whether the venue needs a W-9", 3],
  ["advance_details", "Collect advance details", 3]
] as const;

function memoSnapshot(value: unknown): MemoSnapshot {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as MemoSnapshot) : {};
}

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

function offerTerms(deal: { offerAmountMinor: number | null; currency: string; performanceDate: Date | null }): DealTerms {
  return { feeMinor: deal.offerAmountMinor, currency: deal.currency, date: dealDay(deal.performanceDate) };
}

function payloadObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * Offer to deal. A venue's offer (from a reply or a booking) becomes a DealOffer
 * with review tasks; a counter or an acceptance to the venue is only ever a
 * pending Gmail-draft approval. Accepting records the booking the same way
 * "Booked it" does (confirmed stage, linked show, show checklist).
 */
@Injectable()
export class DealFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
    private readonly opportunities: BookingOpportunitiesService
  ) {}

  private async serializable<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.prisma.client.$transaction(run, { isolationLevel: "Serializable" });
      } catch (error) {
        const code = prismaErrorCode(error);
        if ((code === "P2034" || code === "P2002") && attempt < 2) continue;
        // A raw booking or deal lock can abort after a bandmate changed the terms.
        if (isAbortedSerialization(error) || code === "P2002") {
          throw new ConflictException("This deal changed while you were working on it. Reload and try again.");
        }
        throw error;
      }
    }
  }

  private async lockDeal(tx: Tx, artistId: string, dealId: string) {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "DealOffer" WHERE id = ${dealId} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) throw new NotFoundException("Deal not found");
    return tx.dealOffer.findFirstOrThrow({
      where: { id: dealId, artistId },
      include: { contact: true, opportunity: true, memos: { orderBy: { version: "desc" } } }
    });
  }

  private async writeMemo(tx: Tx, deal: { id: string }, snapshot: Record<string, unknown>) {
    const latest = await tx.dealMemo.aggregate({ where: { dealOfferId: deal.id }, _max: { version: true } });
    return tx.dealMemo.create({ data: { dealOfferId: deal.id, version: (latest._max.version ?? 0) + 1, termsSnapshot: snapshot as Prisma.InputJsonValue } });
  }

  /**
   * The reply this deal started from, the latest counter that has not been
   * superseded, and venue wording that is still waiting for review.
   * Memos are read newest first.
   */
  private dealContext(memos: { termsSnapshot: unknown }[]) {
    let replyId: string | null = null;
    let counter: DealCounter | null = null;
    let trackedOffer = false;
    let counterClosed = false;
    let materialConditions: string | null = null;
    let sawMaterial = false;
    for (const memo of memos) {
      const snapshot = memoSnapshot(memo.termsSnapshot);
      trackedOffer ||= snapshot.source === "tracked_reply";
      if (!replyId && snapshot.replyId) replyId = snapshot.replyId;
      if (snapshot.counterSuperseded) counterClosed = true;
      if (!counter && !counterClosed && snapshot.counter) counter = snapshot.counter;
      if (!sawMaterial && Object.hasOwn(snapshot, "materialConditions")) {
        sawMaterial = true;
        const wording = snapshot.materialConditions?.trim();
        materialConditions = wording ? wording : null;
      }
    }
    return { replyId, counter, trackedOffer, materialConditions };
  }

  private async replyThread(tx: Tx, artistId: string, replyId: string | null, opportunityId: string | null,
    reviewedId: string | undefined, to: string | null | undefined, purpose: "draft" | "book" = "draft") {
    const stale = () => new ConflictException("The conversation changed. Reload Booking and review the latest message.");
    if (!replyId) {
      if (reviewedId) throw stale();
      return null;
    }
    const rows = await tx.bookingReply.findMany({
      where: { ...replyScope(artistId), opportunityId, id: { in: [replyId, reviewedId ?? replyId] } },
      select: { ...answerSelect, subject: true, analysisMode: true }
    });
    const source = rows.find(row => row.id === replyId);
    const current = rows.find(row => row.id === (reviewedId ?? replyId));
    if (!source || !current || current.processingStatus === "archived") throw stale();
    const changed = contactAddress(current.recipient.contact?.email) !== contactAddress(to);
    if (changed && purpose === "draft") {
      throw new ConflictException("The contact changed. Check the buyer email on this deal before drafting.");
    }
    // Agreement and email routing are different decisions. A consistent alternate
    // sender can support a member's booking decision without changing the address.
    const logged = (row: typeof source) => row.analysisMode === "logged" && row.fromEmail === "" &&
      row.providerMessageId.startsWith(LOGGED_REPLY_THREAD_PREFIX);
    const toAddress = contactAddress(to);
    const from = contactAddress(source.fromEmail);
    const latest = contactAddress(current.fromEmail);
    const matchesContact = (logged(source) || (!!from && from === toAddress)) &&
      (logged(current) || (!!latest && latest === toAddress));
    const alternate = purpose === "book" && !!from && (from === latest || logged(current));
    if (purpose === "draft" && !matchesContact) {
      throw new ConflictException("Check the sender against the deal buyer and venue contact before drafting.");
    }
    if (source.id !== current.id && (!replyAfter(current, source) ||
        current.recipientId !== source.recipientId || current.deliveryId !== source.deliveryId ||
        current.providerThreadId !== source.providerThreadId || (!matchesContact && !alternate))) {
      throw new ConflictException("Check who replied and which conversation it belongs to. Open the latest message in Booking before replying manually.");
    }
    const { automatic } = await assertLatest(tx, artistId, current, purpose);
    const skip = changed ? "contact_changed" : automatic ? "automatic_reply"
      : !matchesContact && purpose === "book" ? "different_address" : null;
    return { ...current, skip };
  }

  private async audit(tx: Tx, artistId: string, dealId: string, action: string, actor: StageSignalActor, metadata: Record<string, unknown>) {
    await tx.auditEvent.create({
      data: { artistId, aggregateType: "DealOffer", aggregateId: dealId, action, actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: metadata as Prisma.InputJsonValue }
    });
  }

  private async finishReviewTasks(tx: Tx, artistId: string, dealId: string) {
    await tx.task.updateMany({
      where: { artistId, sourceKey: { in: DEAL_REVIEW_TASKS.map(([key]) => dealTaskKey(dealId, key)) }, status: { not: TaskStatus.done } },
      data: { status: TaskStatus.done }
    });
  }

  /** Read-only: open deals plus the ones accepted in the last 30 days. */
  async list(artistId: string, now = new Date()) {
    const deals = await this.prisma.client.dealOffer.findMany({
      where: {
        artistId,
        OR: [
          { status: { in: [...OPEN_DEAL_STATUSES] as DealStatus[] } },
          { status: DealStatus.accepted, acceptedAt: { gte: new Date(now.getTime() - RECENT_ACCEPTED_DAYS * DAY_MS) } }
        ]
      },
      include: {
        contact: { select: { fullName: true, email: true } },
        opportunity: { select: { id: true, title: true, stage: true, venue: { select: { id: true, driveMinutesFromBase: true, notes: true } } } },
        memos: { orderBy: { version: "desc" }, select: { termsSnapshot: true } }
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: 50
    });
    const counterIds = deals.map((deal) => this.dealContext(deal.memos).counter?.approvalId).filter((id): id is string => Boolean(id));
    const waiting = new Set(
      (counterIds.length
        ? await this.prisma.client.approvalRequest.findMany({ where: { artistId, id: { in: counterIds }, status: { in: OPEN_APPROVAL } }, select: { id: true } })
        : []
      ).map((row) => row.id)
    );
    // Each open offer is checked against the band's rules and the other open offers for the same night.
    const rulesRow = await this.prisma.client.bandBookingRules.findUnique({ where: { artistId } });
    const checks = offerChecks(
      deals.map((deal) => ({ id: deal.id, title: deal.title, status: deal.status, ...offerTerms(deal) })),
      bandRulesFromRow(rulesRow),
      Boolean(rulesRow?.approvedAt),
      Boolean(rulesRow)
    );
    const rules = bandRulesFromRow(rulesRow);
    const [members, pastTravel] = await Promise.all([
      this.prisma.client.bandMember.findMany({
        where: { artistId, active: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { name: true, defaultSplitBasisPoints: true }
      }),
      this.pastTravel(artistId, deals.map((deal) => deal.opportunity?.venue?.id).filter((id): id is string => Boolean(id)), now)
    ]);
    const memberSplits = members.map((member) => ({ name: member.name, basisPoints: member.defaultSplitBasisPoints }));
    const sources = await this.dealSources(artistId, deals.map((deal) => this.dealContext(deal.memos).replyId));
    return deals.map((deal) => {
      const { counter, replyId, materialConditions } = this.dealContext(deal.memos);
      const counterWaiting = Boolean(counter && waiting.has(counter.approvalId));
      const source = replyId ? sources.replies.get(replyId) ?? null : null;
      return {
        id: deal.id,
        updatedAt: deal.updatedAt.toISOString(),
        title: deal.title,
        status: deal.status,
        offer: offerTerms(deal),
        counter,
        counterWaiting,
        terms: deal.terms,
        materialConditions: isOpenDealStatus(deal.status) ? materialConditions : null,
        buyerName: deal.buyerName ?? deal.contact?.fullName ?? null,
        hasBuyerEmail: Boolean(deal.buyerEmail ?? deal.contact?.email),
        replyId,
        opportunity: deal.opportunity,
        eventId: deal.eventId,
        acceptedAt: deal.acceptedAt?.toISOString() ?? null,
        nextStep: dealNextStep(deal.status, counterWaiting),
        check: checks[deal.id] ?? null,
        net: isOpenDealStatus(deal.status) ? this.netFor(deal, rules, memberSplits, pastTravel) : null,
        // Where this offer came from and whether it is seeded sample data. Computed here so buyer emails stay server-side.
        provenance: resolveRecordProvenance({
          channel: source?.channel ?? (replyId ? "email" : "manual"),
          externalUrl: source?.channel === "email" ? gmailThreadUrl(source.threadId) : null,
          website: source?.website ?? null,
          internalHref: replyId ? `/booking?tab=replies#reply-${encodeURIComponent(replyId)}` : deal.opportunity ? `/booking?opportunity=${encodeURIComponent(deal.opportunity.id)}#opportunity-${encodeURIComponent(deal.opportunity.id)}` : null,
          internalLabel: replyId ? "Open in Inbox" : "Open booking",
          recipientId: source?.recipientId ?? null,
          notes: [deal.opportunity?.venue?.notes, source?.notes].filter(Boolean).join("\n") || null,
          email: deal.buyerEmail ?? deal.contact?.email ?? null,
          text: source?.fromEmail ?? null,
          artistSlug: sources.artistSlug,
          noun: "offer"
        })
      };
    });
  }

  /** Reply channel, thread and prospect details behind each deal, plus the band slug, for provenance labels. */
  private async dealSources(artistId: string, replyIds: (string | null)[]) {
    const ids = [...new Set(replyIds.filter((id): id is string => Boolean(id)))];
    const [artist, rows] = await Promise.all([
      this.prisma.client.artist.findUnique({ where: { id: artistId }, select: { slug: true } }),
      ids.length
        ? this.prisma.client.bookingReply.findMany({
          where: { artistId, id: { in: ids } },
          select: {
            id: true, recipientId: true, providerThreadId: true, fromEmail: true, evidence: true,
            recipient: { select: { prospect: { select: { websiteUrl: true, notes: true } } } }
          }
        })
        : Promise.resolve([])
    ]);
    const replies = new Map(rows.map((row) => {
      const evidence = row.evidence && typeof row.evidence === "object" && !Array.isArray(row.evidence) ? row.evidence as Record<string, unknown> : null;
      const channel = typeof evidence?.channel === "string" ? evidence.channel : "email";
      return [row.id, {
        channel,
        threadId: row.providerThreadId,
        recipientId: row.recipientId,
        fromEmail: row.fromEmail,
        website: row.recipient?.prospect?.websiteUrl ?? null,
        notes: row.recipient?.prospect?.notes ?? null
      }];
    }));
    return { artistSlug: artist?.slug ?? null, replies };
  }

  /** Net math for one open offer: travel from the last show at this venue, else the drive time. */
  private netFor(
    deal: { currency: string; offerAmountMinor: number | null; opportunity: { venue: { id: string; driveMinutesFromBase: number | null } | null } | null },
    rules: ReturnType<typeof bandRulesFromRow>,
    members: { name: string; basisPoints: number | null }[],
    pastTravel: Map<string, { on: string; byCurrency: Map<string, number> }>
  ) {
    const venue = deal.opportunity?.venue ?? null;
    const past = venue ? pastTravel.get(venue.id) ?? null : null;
    const spent = past?.byCurrency.get(deal.currency.toUpperCase()) ?? null;
    return offerNet({
      feeMinor: deal.offerAmountMinor,
      currency: deal.currency,
      floorMinor: rules.feeFloorMinor,
      floorCurrency: rules.currency,
      pastTravelMinor: spent,
      pastTravelOn: spent !== null ? past!.on : null,
      driveMinutes: venue?.driveMinutesFromBase ?? null,
      members
    });
  }

  /** Travel spent at the latest past show at each venue, by currency. Only travel-like expense categories count. */
  private async pastTravel(artistId: string, venueIds: string[], now: Date) {
    const result = new Map<string, { on: string; byCurrency: Map<string, number> }>();
    if (!venueIds.length) return result;
    const events = await this.prisma.client.bandEvent.findMany({
      where: { artistId, venueId: { in: [...new Set(venueIds)] }, status: { not: "cancelled" }, startsAt: { lt: now }, expenses: { some: {} } },
      orderBy: [{ startsAt: "desc" }, { id: "asc" }],
      take: 200,
      select: { venueId: true, startsAt: true, expenses: { where: { artistId }, select: { category: true, amountMinor: true, currency: true } } }
    });
    for (const event of events) {
      if (!event.venueId || result.has(event.venueId)) continue;
      const travel = event.expenses.filter((expense) => OFFER_TRAVEL_CATEGORY.test(expense.category));
      if (!travel.length) continue;
      const byCurrency = new Map<string, number>();
      for (const expense of travel) {
        const key = expense.currency.toUpperCase();
        byCurrency.set(key, (byCurrency.get(key) ?? 0) + expense.amountMinor);
      }
      result.set(event.venueId, { on: event.startsAt!.toISOString().slice(0, 10), byCurrency });
    }
    return result;
  }

  /** Capture an offer as a deal with review tasks. A repeat returns the existing deal. */
  async start(artistId: string, input: DealStartInput, actor: Actor, now = new Date()) {
    return this.serializable(async (tx) => {
      const reply = input.replyId
        ? await tx.bookingReply.findFirst({ where: { id: input.replyId, artistId } })
        : null;
      if (input.replyId && !reply) throw new NotFoundException("Booking reply not found");
      const opportunityId = reply ? reply.opportunityId : input.opportunityId;
      if (!opportunityId) {
        throw new BadRequestException(reply ? "Link this reply to a booking first." : "Start a deal from one reply or one booking");
      }
      const result = await this.saveOffer(tx, artistId, opportunityId, reply, actor, now, false);
      if (!result) throw new BadRequestException("This booking is closed.");
      return result;
    });
  }

  /** Capture terms from a real campaign reply in the transaction that records it. */
  async captureTrackedOffer(
    tx: Tx, artistId: string,
    reply: Pick<OfferReply, "id" | "recipientId" | "receivedAt" | "fromName"> & { opportunityId: string | null },
    read: CampaignReplyRead, actor: StageSignalActor, now = new Date()
  ) {
    if (!reply.opportunityId || read.kind !== "offer") return;
    const date = read.offeredDates[0];
    return this.saveOffer(tx, artistId, reply.opportunityId, {
      ...reply,
      proposedDate: date ? new Date(`${date}T12:00:00.000Z`) : null,
      proposedFeeMinor: read.proposedFeeMinor,
      proposedCurrency: read.proposedCurrency,
      materialConditions: read.materialConditions
    }, actor, now, true);
  }

  private async saveOffer(
    tx: Tx, artistId: string, opportunityId: string, reply: OfferReply | null, actor: StageSignalActor, now: Date, tracked: boolean
  ) {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingOpportunity" WHERE id = ${opportunityId} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) throw new NotFoundException("Booking opportunity not found");
    const opportunity = await tx.bookingOpportunity.findFirstOrThrow({ where: { id: opportunityId, artistId } });
    if (opportunity.stage === BookingStage.closed || (tracked && opportunity.stage === BookingStage.confirmed)) return null;

    const existing = await tx.dealOffer.findFirst({
      where: { artistId, opportunityId, status: { in: [...OPEN_DEAL_STATUSES, "accepted"] as DealStatus[] } },
      orderBy: { createdAt: "desc" }
    });
    if (existing?.status === DealStatus.accepted) {
      if (tracked) return null;
      throw new ConflictException("This booking already has an accepted deal.");
    }
    let prior: ReturnType<DealFlowService["dealContext"]> | null = null;
    if (existing) {
      if (!tracked || !reply) return { deal: existing, reused: true };
      const memos = await tx.dealMemo.findMany({
        where: { dealOfferId: existing.id }, orderBy: { version: "desc" }, select: { termsSnapshot: true }
      });
      prior = this.dealContext(memos);
      if (prior.replyId) {
        const previous = await tx.bookingReply.findFirst({ where: { id: prior.replyId, artistId }, select: { receivedAt: true } });
        if (previous && previous.receivedAt >= reply.receivedAt) return { deal: existing, reused: true };
      }
    }

    const recipient = reply ? await tx.bookingCampaignRecipient.findFirst({
      where: { id: reply.recipientId, campaign: { artistId }, prospect: { artistId } },
      select: { contact: { select: { artistId: true, id: true, fullName: true, email: true } } }
    }) : null;
    const contact = recipient?.contact?.artistId === artistId ? recipient.contact : null;
    const materialConditions = reply?.materialConditions?.trim() || null;
    const keptTerms = existing?.terms && existing.terms !== prior?.materialConditions && existing.terms !== materialConditions
      ? existing.terms
      : null;
    const { withdrewCounter, expiredApprovalIds } = existing
      ? await this.expireWaitingDrafts(tx, artistId, opportunityId, prior?.counter?.approvalId ?? null, prior?.replyId ?? null)
      : { withdrewCounter: false, expiredApprovalIds: [] };
    const changes = {
      offerAmountMinor: tracked && materialConditions && reply?.proposedFeeMinor === null
        ? null
        : reply?.proposedFeeMinor ?? existing?.offerAmountMinor ?? opportunity.proposedFeeMinor,
      currency: (reply?.proposedCurrency ?? existing?.currency ?? opportunity.proposedCurrency ?? "USD").toUpperCase(),
      performanceDate: reply?.proposedDate ?? existing?.performanceDate ?? opportunity.targetDate,
      // Venue wording stays on the memo. It is not written into the contract terms field.
      terms: reply ? keptTerms : (existing?.terms ?? opportunity.negotiationConditions ?? null),
      ...(withdrewCounter && existing?.status === DealStatus.negotiating ? { status: DealStatus.proposed } : {})
    };
    const venue = opportunity.venueId ? await tx.venue.findFirst({
      where: { id: opportunity.venueId, artistId }, select: { name: true }
    }) : null;
    const title = venue?.name ?? opportunity.title;
    const deal = existing ? await tx.dealOffer.update({
      where: { id: existing.id },
      data: { ...changes, updatedAt: new Date(Math.max(now.getTime(), existing.updatedAt.getTime() + 1)) }
    }) : await tx.dealOffer.create({
      data: {
        ...changes, artistId, opportunityId, contactId: contact?.id ?? null, status: DealStatus.proposed,
        title: `${title} offer`, depositDueAt: opportunity.depositDueAt,
        buyerName: contact?.fullName ?? reply?.fromName ?? null, buyerEmail: contact?.email ?? null
      }
    });
    await this.writeMemo(tx, deal, {
      source: tracked ? "tracked_reply" : reply ? "reply" : "opportunity",
      replyId: reply?.id ?? null, status: deal.status,
      offer: offerTerms(deal), terms: deal.terms, materialConditions,
      ...(withdrewCounter ? { counterSuperseded: true } : {}),
      depositDueAt: deal.depositDueAt?.toISOString() ?? null
    });
    const tasks = tracked ? [...DEAL_REVIEW_TASKS, ...TRACKED_OFFER_TASKS] : DEAL_REVIEW_TASKS;
    await tx.task.createMany({
      data: tasks.map(([key, label, days]) => ({
        artistId, opportunityId, title: `${label}: ${title}`,
        sourceKey: dealTaskKey(deal.id, key), dueAt: new Date(now.getTime() + days * DAY_MS)
      })),
      skipDuplicates: true
    });
    await applyStageSignal(tx, artistId, opportunityId, "offer_received", actor, { dealId: deal.id });
    await this.audit(tx, artistId, deal.id, existing ? "deal.offer_updated" : "deal.started", actor, {
      opportunityId, replyId: reply?.id ?? null, tracked, withdrewCounter, expiredApprovalIds
    });
    return { deal, reused: false };
  }

  /**
   * Expire a counter or offer-coach draft that is still waiting once a newer offer
   * replaces the one it answers, or the band accepts or passes on it.
   * An approved row with executionAttemptedAt set is mid-send and stays for reconciliation.
   * Nothing is sent.
   */
  private async expireWaitingDrafts(
    tx: Tx, artistId: string, opportunityId: string | null, counterApprovalId: string | null, replyId: string | null
  ) {
    const stillWaiting = { status: { in: OPEN_APPROVAL }, executionAttemptedAt: null };
    const counter = counterApprovalId ? await tx.approvalRequest.updateManyAndReturn({
      where: { artistId, id: counterApprovalId, ...stillWaiting },
      data: { status: ApprovalStatus.expired },
      select: { id: true }
    }) : [];
    const sameOffer = [
      ...(opportunityId ? [{ opportunityId }] : []),
      ...(replyId ? [{ payload: { path: ["bookingReplyId"], equals: replyId } }] : [])
    ];
    const pending = sameOffer.length ? await tx.approvalRequest.findMany({
      where: { artistId, ...stillWaiting, actionType: { in: ["outbound_email_batch", "booking_agent_reply_review"] }, OR: sameOffer },
      select: { id: true, payload: true }
    }) : [];
    const coachIds = pending.flatMap((row) => {
      if (counterApprovalId && row.id === counterApprovalId) return [];
      return typeof payloadObject(row.payload).offerCoachKey === "string" ? [row.id] : [];
    });
    const coach = coachIds.length ? await tx.approvalRequest.updateManyAndReturn({
      where: { artistId, id: { in: coachIds }, ...stillWaiting },
      data: { status: ApprovalStatus.expired },
      select: { id: true }
    }) : [];
    return { withdrewCounter: counter.length > 0, expiredApprovalIds: [...counter, ...coach].map(({ id }) => id) };
  }

  /** Prepare a counter as one pending Gmail-draft approval. Never sends. One open counter per deal. */
  async prepareCounter(artistId: string, dealId: string, input: DealCounterInput, actor: Actor, now = new Date()) {
    const createdIds: string[] = [];
    const result = await this.serializable(async (tx) => {
      const deal = await this.lockDeal(tx, artistId, dealId);
      if (!isOpenDealStatus(deal.status)) throw new BadRequestException(`This deal is already ${deal.status}.`);
      const { replyId, counter: previous } = this.dealContext(deal.memos);
      if (previous) {
        const open = await tx.approvalRequest.count({ where: { artistId, id: previous.approvalId, status: { in: OPEN_APPROVAL } } });
        if (open) throw new ConflictException("A counter for this deal is already waiting in Approvals.");
      }
      const sameOffer = [
        ...(deal.opportunityId ? [{ opportunityId: deal.opportunityId }] : []),
        ...(replyId ? [{ payload: { path: ["bookingReplyId"], equals: replyId } }] : [])
      ];
      const reviews = sameOffer.length ? await tx.approvalRequest.findMany({
        where: { artistId, status: { in: OPEN_APPROVAL }, actionType: { in: ["outbound_email_batch", "booking_agent_reply_review"] }, OR: sameOffer },
        select: { payload: true }
      }) : [];
      if (reviews.some((row) => typeof payloadObject(row.payload).offerCoachKey === "string")) {
        throw new ConflictException("A draft for this offer is already waiting in Approvals. Review it there before writing a counter.");
      }
      const to = deal.buyerEmail ?? deal.contact?.email;
      if (!to) throw new BadRequestException("Add the venue's email to the deal first.");
      await assertVenuesContactable(tx, artistId, [deal.opportunity?.venueId, deal.contact?.venueId]);
      const thread = await this.replyThread(tx, artistId, replyId, deal.opportunityId, input.reviewedReplyId, to);
      const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true } });
      const draft = input.subject && input.body
        ? { subject: input.subject, body: input.body }
        : dealCounterDraft({ contactName: deal.buyerName ?? deal.contact?.fullName ?? null, artistName: artist.name, subject: thread?.subject ?? null }, offerTerms(deal), input);
      const [approval] = await this.approvals.createMany(artistId, [{
        title: `Draft counter to ${deal.title}`,
        actionType: "outbound_email_batch",
        payload: {
          drafts: [{ message: { to, subject: draft.subject, body: draft.body, ...(thread && !isLoggedReplyThread(thread.providerThreadId) ? { threadId: thread.providerThreadId } : {}) } }],
          ...(thread ? { bookingReplyId: thread.id } : {}),
          dealCounterFor: deal.id
        },
        opportunityId: deal.opportunityId,
        proposedBy: actor.actorLabel,
        status: ApprovalStatus.pending,
        actorOperatorId: actor.actorOperatorId
      }], { tx, collectCreatedIds: createdIds });
      if (!approval) throw new ConflictException("The counter could not be prepared. Nothing was sent.");
      const counter: DealCounter = {
        feeMinor: input.feeMinor ?? null, date: input.date ?? null, note: input.note ?? null, approvalId: approval.id, at: now.toISOString()
      };
      const updated = await tx.dealOffer.update({ where: { id: deal.id }, data: { status: DealStatus.negotiating } });
      await this.writeMemo(tx, deal, { source: "counter", replyId, status: updated.status, offer: offerTerms(deal), counter });
      await this.audit(tx, artistId, deal.id, "deal.counter_prepared", actor, { approvalId: approval.id, feeMinor: counter.feeMinor, date: counter.date });
      return { deal: updated, approval, preview: draft };
    });
    this.approvals.notifyCreatedApprovals(artistId, createdIds);
    return result;
  }

  /**
   * Accept the deal: record the booking (confirmed stage, linked show, show
   * checklist), add deal tasks, and prepare an acceptance as a pending
   * Gmail-draft approval. Only a person calls this, after the venue offered
   * these terms or said yes to the counter.
   */
  async accept(
    artistId: string, dealId: string, input: DealAcceptInput, actor: Actor, now = new Date(),
    onConfirmed?: (newlyConfirmed: boolean) => void
  ) {
    const { result, createdIds, newlyConfirmed } = await saveShowOnce(this.prisma.client, null, async (tx) => {
      const createdIds: string[] = [];
      let newlyConfirmed = false;
      const deal = await this.lockDeal(tx, artistId, dealId);
      if (deal.status === DealStatus.accepted) throw new ConflictException("This deal is already accepted.");
      if (!isOpenDealStatus(deal.status)) throw new BadRequestException(`This deal is already ${deal.status}.`);
      if (!deal.opportunityId) throw new BadRequestException("Link this deal to a booking first.");
      const { replyId, counter, trackedOffer, materialConditions } = this.dealContext(deal.memos);
      if ((trackedOffer || input.expectedUpdatedAt) &&
          (!input.expectedUpdatedAt || Date.parse(input.expectedUpdatedAt) !== deal.updatedAt.getTime())) {
        throw new ConflictException("The offer changed. Reload and review it before booking.");
      }
      if (input.basis === "our_counter" && counter) {
        const open = await tx.approvalRequest.count({ where: { artistId, id: counter.approvalId, status: { in: OPEN_APPROVAL } } });
        if (open) throw new BadRequestException("Your counter has not gone out yet. Approve it and wait for their answer first.");
      }
      const decided = dealAcceptTerms(input.basis, offerTerms(deal), counter);
      if (!decided.ok) throw new BadRequestException(decided.reason);
      const terms = decided.terms;
      const day = terms.date as string;

      const priorEvent = await tx.bandEvent.findUnique({ where: { opportunityId: deal.opportunityId } });
      if (priorEvent?.artistId === artistId && deal.opportunity?.stage === BookingStage.confirmed) {
        const bookedDay = eventLocalDate(priorEvent) ?? dealDay(deal.opportunity.targetDate);
        if (bookedDay !== day) {
          throw new ConflictException("This booking is already confirmed for a different date. Update the show first.");
        }
      }
      const booked = await this.opportunities.bookedWithin(tx, artistId, deal.opportunityId, {
        date: day, ...(trackedOffer || terms.feeMinor !== null ? { feeMinor: terms.feeMinor } : {}), currency: terms.currency,
        acknowledgeConflicts: input.acknowledgeConflicts
      }, actor, (value) => { newlyConfirmed = value; });

      // Show the venue's date refusal first. A stale decision still rolls back
      // this whole transaction even when no email would be prepared.
      const to = deal.buyerEmail ?? deal.contact?.email;
      const thread = await this.replyThread(tx, artistId, replyId, deal.opportunityId, input.reviewedReplyId, to, "book");
      const accepted = await tx.dealOffer.update({
        where: { id: deal.id },
        data: {
          status: DealStatus.accepted, acceptedAt: now, eventId: booked.event.id,
          offerAmountMinor: terms.feeMinor, performanceDate: new Date(`${day}T12:00:00.000Z`),
          ...(deal.terms && deal.terms === materialConditions ? { terms: null } : {})
        }
      });
      const { expiredApprovalIds } = await this.expireWaitingDrafts(tx, artistId, deal.opportunityId, counter?.approvalId ?? null, replyId);
      await this.writeMemo(tx, deal, { source: "accept", basis: input.basis, replyId, status: accepted.status, accepted: terms, counter });
      await this.finishReviewTasks(tx, artistId, deal.id);
      if (trackedOffer) {
        await tx.task.updateMany({
          where: { artistId, sourceKey: { startsWith: dealTaskKey(deal.id, "") } }, data: { eventId: booked.event.id }
        });
        await tx.task.updateMany({
          where: { artistId, sourceKey: dealTaskKey(deal.id, "confirm_date") }, data: { status: TaskStatus.done }
        });
      }
      await tx.task.createMany({
        data: [
          ...DEAL_ACCEPTED_TASKS.map(([key, title, days]) => ({
            artistId, opportunityId: deal.opportunityId, eventId: booked.event.id, title,
            sourceKey: dealTaskKey(deal.id, key), dueAt: new Date(now.getTime() + days * DAY_MS)
          })),
          ...(deal.depositDueAt ? [{
            artistId, opportunityId: deal.opportunityId, eventId: booked.event.id, title: DEAL_DEPOSIT_TASK[1],
            sourceKey: dealTaskKey(deal.id, DEAL_DEPOSIT_TASK[0]), dueAt: deal.depositDueAt
          }] : [])
        ],
        skipDuplicates: true
      });

      let approval = null;
      let preview = null;
      // The booking is recorded either way; nothing is drafted to a venue marked do not contact.
      const blocked = await doNotContactVenues(tx, artistId, [deal.opportunity?.venueId, deal.contact?.venueId]);
      const draftSkipped = blocked.size ? venueDoNotContactRefusal([...blocked.values()], "Nothing was prepared.")
        : thread?.skip === "automatic_reply" ? "An automatic reply paused email. No draft was prepared."
        : thread?.skip === "different_address" ? "The sender differs from the saved contact. Verify the address before replying. No draft was prepared."
        : thread?.skip === "contact_changed" ? "The contact changed. Check the buyer email on this deal. No draft was prepared."
        : null;
      if (to && !draftSkipped) {
        const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true } });
        preview = input.subject && input.body
          ? { subject: input.subject, body: input.body }
          : dealAcceptDraft({ contactName: deal.buyerName ?? deal.contact?.fullName ?? null, artistName: artist.name, subject: thread?.subject ?? null }, terms);
        [approval] = await this.approvals.createMany(artistId, [{
          title: `Draft acceptance to ${deal.title}`,
          actionType: "outbound_email_batch",
          payload: {
            drafts: [{ message: { to, subject: preview.subject, body: preview.body, ...(thread && !isLoggedReplyThread(thread.providerThreadId) ? { threadId: thread.providerThreadId } : {}) } }],
            ...(thread ? { bookingReplyId: thread.id } : {})
          },
          opportunityId: deal.opportunityId,
          proposedBy: actor.actorLabel,
          status: ApprovalStatus.pending,
          actorOperatorId: actor.actorOperatorId
        }], { tx, collectCreatedIds: createdIds });
      }
      await this.audit(tx, artistId, deal.id, "deal.accepted", actor, {
        basis: input.basis, opportunityId: deal.opportunityId, eventId: booked.event.id, approvalId: approval?.id ?? null,
        draftSkipped: blocked.size ? "do_not_contact" : thread?.skip ?? null, expiredApprovalIds
      });
      const tasks = await tx.task.findMany({
        where: { artistId, OR: [{ sourceKey: { startsWith: dealTaskKey(deal.id, "") } }, { id: { in: booked.tasks.map((task) => task.id) } }] },
        select: { id: true, title: true, dueAt: true, status: true, sourceKey: true },
        orderBy: [{ dueAt: "asc" }, { sourceKey: "asc" }]
      });
      const result = { deal: accepted, opportunity: booked.opportunity, event: booked.event, tasks, approval, preview, draftSkipped };
      return { result, createdIds, newlyConfirmed };
    }, BOOKING_REPLAY);
    onConfirmed?.(newlyConfirmed);
    this.approvals.notifyCreatedApprovals(artistId, createdIds);
    await prepareShowPromotionIfReady(
      this.prisma, this.approvals, new AuditService(this.prisma), artistId, result.event?.id,
      actor.actorOperatorId, actor.actorLabel
    );
    return result;
  }

  /** The band passes. Nothing is sent; answer the venue from "Needs you" if you want to. */
  async pass(artistId: string, dealId: string, actor: Actor) {
    return this.serializable(async (tx) => {
      const deal = await this.lockDeal(tx, artistId, dealId);
      if (!isOpenDealStatus(deal.status)) throw new BadRequestException(`This deal is already ${deal.status}.`);
      const { replyId, counter } = this.dealContext(deal.memos);
      const updated = await tx.dealOffer.update({ where: { id: deal.id }, data: { status: DealStatus.declined } });
      if (deal.opportunity?.artistId === artistId && deal.opportunity.stage === BookingStage.hold) {
        await releaseBookingHold(tx, artistId, deal.opportunity.id, actor);
      }
      const { expiredApprovalIds } = await this.expireWaitingDrafts(tx, artistId, deal.opportunityId, counter?.approvalId ?? null, replyId);
      await this.writeMemo(tx, deal, { source: "pass", replyId, status: updated.status, offer: offerTerms(deal) });
      await tx.task.updateMany({
        where: { artistId, sourceKey: { startsWith: dealTaskKey(deal.id, "") }, status: { not: TaskStatus.done } },
        data: { status: TaskStatus.done }
      });
      await this.audit(tx, artistId, deal.id, "deal.passed", actor, { opportunityId: deal.opportunityId, expiredApprovalIds });
      return { deal: updated };
    });
  }
}

