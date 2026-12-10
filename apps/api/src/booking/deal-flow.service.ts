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
  isOpenDealStatus,
  OFFER_TRAVEL_CATEGORY,
  offerChecks,
  offerNet,
  venueDoNotContactRefusal,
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
import { PrismaService } from "../prisma/prisma.service";
import { bandRulesFromRow } from "./band-rules.service";
import { releaseBookingHold } from "./booking-holds.service";
import { BookingOpportunitiesService } from "./booking-opportunities.service";
import { applyStageSignal } from "./stage-automation";
import { assertVenuesContactable, doNotContactVenues } from "./venue-do-not-contact";

type Actor = { actorLabel: string; actorOperatorId: string };
type Tx = Prisma.TransactionClient;

const OPEN_APPROVAL: ApprovalStatus[] = [ApprovalStatus.proposed, ApprovalStatus.pending, ApprovalStatus.approved];
const DAY_MS = 86_400_000;
/** Accepted deals stay on the list this long so the band sees what just got booked. */
const RECENT_ACCEPTED_DAYS = 30;

type MemoSnapshot = { source?: "reply" | "opportunity"; replyId?: string | null; counter?: DealCounter | null };

function memoSnapshot(value: unknown): MemoSnapshot {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as MemoSnapshot) : {};
}

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

function offerTerms(deal: { offerAmountMinor: number | null; currency: string; performanceDate: Date | null }): DealTerms {
  return { feeMinor: deal.offerAmountMinor, currency: deal.currency, date: dealDay(deal.performanceDate) };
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
        if (code === "P2034" || code === "P2002") throw new ConflictException("This deal changed while you were working on it. Reload and try again.");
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

  /** The reply this deal started from (for the email thread), and the latest counter. */
  private dealContext(memos: { termsSnapshot: unknown }[]) {
    let replyId: string | null = null;
    let counter: DealCounter | null = null;
    for (const memo of memos) {
      const snapshot = memoSnapshot(memo.termsSnapshot);
      if (!replyId && snapshot.replyId) replyId = snapshot.replyId;
      if (!counter && snapshot.counter) counter = snapshot.counter;
    }
    return { replyId, counter };
  }

  private async replyThread(tx: Tx, artistId: string, replyId: string | null) {
    if (!replyId) return null;
    return tx.bookingReply.findFirst({ where: { id: replyId, artistId }, select: { id: true, providerThreadId: true, subject: true } });
  }

  private async audit(tx: Tx, artistId: string, dealId: string, action: string, actor: Actor, metadata: Record<string, unknown>) {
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
        opportunity: { select: { id: true, title: true, stage: true, venue: { select: { id: true, driveMinutesFromBase: true } } } },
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
    return deals.map((deal) => {
      const { counter, replyId } = this.dealContext(deal.memos);
      const counterWaiting = Boolean(counter && waiting.has(counter.approvalId));
      return {
        id: deal.id,
        title: deal.title,
        status: deal.status,
        offer: offerTerms(deal),
        counter,
        counterWaiting,
        terms: deal.terms,
        buyerName: deal.buyerName ?? deal.contact?.fullName ?? null,
        hasBuyerEmail: Boolean(deal.buyerEmail ?? deal.contact?.email),
        replyId,
        opportunity: deal.opportunity,
        eventId: deal.eventId,
        acceptedAt: deal.acceptedAt?.toISOString() ?? null,
        nextStep: dealNextStep(deal.status, counterWaiting),
        check: checks[deal.id] ?? null,
        net: isOpenDealStatus(deal.status) ? this.netFor(deal, rules, memberSplits, pastTravel) : null
      };
    });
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

  /** Capture an offer as a deal with review tasks. One open deal per booking; a repeat returns it. */
  async start(artistId: string, input: DealStartInput, actor: Actor, now = new Date()) {
    return this.serializable(async (tx) => {
      let reply: Prisma.BookingReplyGetPayload<{ include: { recipient: { include: { contact: true; prospect: true } } } }> | null = null;
      let opportunityId = input.opportunityId ?? null;
      if (input.replyId) {
        reply = await tx.bookingReply.findFirst({ where: { id: input.replyId, artistId }, include: { recipient: { include: { contact: true, prospect: true } } } });
        if (!reply) throw new NotFoundException("Booking reply not found");
        if (!reply.opportunityId) throw new BadRequestException("Link this reply to a booking first.");
        opportunityId = reply.opportunityId;
      }
      if (!opportunityId) throw new BadRequestException("Start a deal from one reply or one booking");
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingOpportunity" WHERE id = ${opportunityId} AND "artistId" = ${artistId} FOR UPDATE`;
      if (!locked.length) throw new NotFoundException("Booking opportunity not found");
      const opportunity = await tx.bookingOpportunity.findFirstOrThrow({ where: { id: opportunityId, artistId }, include: { venue: { select: { name: true } } } });
      if (opportunity.stage === BookingStage.closed) throw new BadRequestException("This booking is closed.");

      const existing = await tx.dealOffer.findFirst({
        where: { artistId, opportunityId, status: { in: [...OPEN_DEAL_STATUSES, "accepted"] as DealStatus[] } },
        orderBy: { createdAt: "desc" }
      });
      if (existing?.status === DealStatus.accepted) throw new ConflictException("This booking already has an accepted deal.");
      if (existing) return { deal: existing, reused: true };

      const contact = reply?.recipient.contact ?? null;
      const deal = await tx.dealOffer.create({
        data: {
          artistId,
          opportunityId,
          contactId: contact?.id ?? null,
          status: DealStatus.proposed,
          title: `${opportunity.venue?.name ?? opportunity.title} offer`,
          offerAmountMinor: reply?.proposedFeeMinor ?? opportunity.proposedFeeMinor,
          currency: (reply?.proposedCurrency ?? opportunity.proposedCurrency ?? "USD").toUpperCase(),
          performanceDate: reply?.proposedDate ?? opportunity.targetDate,
          depositDueAt: opportunity.depositDueAt,
          terms: reply?.materialConditions ?? opportunity.negotiationConditions,
          buyerName: contact?.fullName ?? reply?.fromName ?? null,
          buyerEmail: contact?.email ?? null
        }
      });
      await this.writeMemo(tx, deal, {
        source: reply ? "reply" : "opportunity", replyId: reply?.id ?? null, status: deal.status,
        offer: offerTerms(deal), terms: deal.terms, depositDueAt: deal.depositDueAt?.toISOString() ?? null
      });
      await tx.task.createMany({
        data: DEAL_REVIEW_TASKS.map(([key, title, days]) => ({
          artistId, opportunityId, title: `${title}: ${opportunity.venue?.name ?? opportunity.title}`,
          sourceKey: dealTaskKey(deal.id, key), dueAt: new Date(now.getTime() + days * DAY_MS)
        })),
        skipDuplicates: true
      });
      await applyStageSignal(tx, artistId, opportunityId, "offer_received", actor, { dealId: deal.id });
      await this.audit(tx, artistId, deal.id, "deal.started", actor, { opportunityId, replyId: reply?.id ?? null });
      return { deal, reused: false };
    });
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
      const to = deal.buyerEmail ?? deal.contact?.email;
      if (!to) throw new BadRequestException("Add the venue's email to the deal first.");
      await assertVenuesContactable(tx, artistId, [deal.opportunity?.venueId, deal.contact?.venueId]);
      const thread = await this.replyThread(tx, artistId, replyId);
      const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true } });
      const draft = input.subject && input.body
        ? { subject: input.subject, body: input.body }
        : dealCounterDraft({ contactName: deal.buyerName ?? deal.contact?.fullName ?? null, artistName: artist.name, subject: thread?.subject ?? null }, offerTerms(deal), input);
      const [approval] = await this.approvals.createMany(artistId, [{
        title: `Draft counter to ${deal.title}`,
        actionType: "outbound_email_batch",
        payload: {
          drafts: [{ message: { to, subject: draft.subject, body: draft.body, ...(thread ? { threadId: thread.providerThreadId } : {}) } }],
          ...(thread ? { bookingReplyId: thread.id } : {})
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
  async accept(artistId: string, dealId: string, input: DealAcceptInput, actor: Actor, now = new Date()) {
    const createdIds: string[] = [];
    const result = await this.serializable(async (tx) => {
      const deal = await this.lockDeal(tx, artistId, dealId);
      if (deal.status === DealStatus.accepted) throw new ConflictException("This deal is already accepted.");
      if (!isOpenDealStatus(deal.status)) throw new BadRequestException(`This deal is already ${deal.status}.`);
      if (!deal.opportunityId) throw new BadRequestException("Link this deal to a booking first.");
      const { replyId, counter } = this.dealContext(deal.memos);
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
        date: day, ...(terms.feeMinor !== null ? { feeMinor: terms.feeMinor } : {}), currency: terms.currency,
        acknowledgeConflicts: input.acknowledgeConflicts
      }, actor);

      const accepted = await tx.dealOffer.update({
        where: { id: deal.id },
        data: {
          status: DealStatus.accepted, acceptedAt: now, eventId: booked.event.id,
          offerAmountMinor: terms.feeMinor, performanceDate: new Date(`${day}T12:00:00.000Z`)
        }
      });
      await this.writeMemo(tx, deal, { source: "accept", basis: input.basis, replyId, status: accepted.status, accepted: terms, counter });
      await this.finishReviewTasks(tx, artistId, deal.id);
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
      const draftSkipped = blocked.size ? venueDoNotContactRefusal([...blocked.values()], "Nothing was prepared.") : null;
      const to = deal.buyerEmail ?? deal.contact?.email;
      if (to && !draftSkipped) {
        const thread = await this.replyThread(tx, artistId, replyId);
        const artist = await tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true } });
        preview = input.subject && input.body
          ? { subject: input.subject, body: input.body }
          : dealAcceptDraft({ contactName: deal.buyerName ?? deal.contact?.fullName ?? null, artistName: artist.name, subject: thread?.subject ?? null }, terms);
        [approval] = await this.approvals.createMany(artistId, [{
          title: `Draft acceptance to ${deal.title}`,
          actionType: "outbound_email_batch",
          payload: {
            drafts: [{ message: { to, subject: preview.subject, body: preview.body, ...(thread ? { threadId: thread.providerThreadId } : {}) } }],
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
        draftSkipped: draftSkipped ? "do_not_contact" : null
      });
      const tasks = await tx.task.findMany({
        where: { artistId, OR: [{ sourceKey: { startsWith: dealTaskKey(deal.id, "") } }, { id: { in: booked.tasks.map((task) => task.id) } }] },
        select: { id: true, title: true, dueAt: true, status: true, sourceKey: true },
        orderBy: [{ dueAt: "asc" }, { sourceKey: "asc" }]
      });
      return { deal: accepted, opportunity: booked.opportunity, event: booked.event, tasks, approval, preview, draftSkipped };
    });
    this.approvals.notifyCreatedApprovals(artistId, createdIds);
    return result;
  }

  /** The band passes. Nothing is sent; answer the venue from "Needs you" if you want to. */
  async pass(artistId: string, dealId: string, actor: Actor) {
    return this.serializable(async (tx) => {
      const deal = await this.lockDeal(tx, artistId, dealId);
      if (!isOpenDealStatus(deal.status)) throw new BadRequestException(`This deal is already ${deal.status}.`);
      const updated = await tx.dealOffer.update({ where: { id: deal.id }, data: { status: DealStatus.declined } });
      if (deal.opportunity?.artistId === artistId && deal.opportunity.stage === BookingStage.hold) {
        await releaseBookingHold(tx, artistId, deal.opportunity.id, actor);
      }
      await this.writeMemo(tx, deal, { source: "pass", replyId: this.dealContext(deal.memos).replyId, status: updated.status, offer: offerTerms(deal) });
      await this.finishReviewTasks(tx, artistId, deal.id);
      await this.audit(tx, artistId, deal.id, "deal.passed", actor, { opportunityId: deal.opportunityId });
      return { deal: updated };
    });
  }
}

