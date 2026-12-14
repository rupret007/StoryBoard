import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  counterOffers, evaluateOffer, isBookingOptedOut, knownIanaTimeZone, offerContactBlock, OFFER_DATE_UNCERTAIN, offerMoves, OPEN_DEAL_STATUSES, showDateTiming,
  type CounterTier, type OfferCheckView, type OfferCheckSource
} from "@storyboard/shared";
import { createHash } from "node:crypto";
import { ApprovalsService } from "../approvals/approvals.service";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { agentOfferSources, lockAgentOffer } from "./offer-coach-agent";
import { loadOfferContexts } from "./offer-coach-context";
import { counterOfferDraft, offerCoachApproval, offerCoachDraft } from "./offer-coach-draft";
import {
  campaignOfferInclude, campaignOfferSource, campaignOfferWhere, dealOfferInclude, dealOfferSource, dealReplyId, recentReplyOrder,
  type CampaignOfferRow, type DealOfferRow, type OfferSource
} from "./offer-coach-sources";
import { loadUnsettledShows } from "./unsettled-shows";
import { assertOutboundStillContactable, assertRecipientsContactable, assertVenuesContactable } from "./venue-do-not-contact";
import { optedOutVenueIds } from "./venue-opt-out";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };
const openApproval = ["proposed", "pending", "approved"] as const;
const offerApprovalTypes = ["outbound_email_batch", "booking_agent_reply_review"];
const messageKey = (providerMessageId: string) => `message:${providerMessageId}`;
const checkKey = (record: OfferSource) => record.campaignReplyId ? `campaign:${record.campaignReplyId}` : `${record.source}:${record.id}`;
const threadKey = (reply: CampaignOfferRow) => `${reply.recipientId}:\0${reply.providerThreadId}`;

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function openKeys(payload: unknown) {
  const value = asObject(payload);
  return [
    ...(typeof value.offerCoachKey === "string" ? [value.offerCoachKey] : []),
    ...(typeof value.bookingReplyId === "string" ? [`campaign:${value.bookingReplyId}`] : []),
    ...(typeof value.replyId === "string" ? [`agent:${value.replyId}`] : []),
    ...(typeof value.dealCounterFor === "string" ? [`deal:${value.dealCounterFor}`] : []),
    ...(typeof value.offerCoachMessageId === "string" ? [messageKey(value.offerCoachMessageId)] : [])
  ];
}

type LinkedReply = { source: OfferSource | null; superseded: boolean };

@Injectable()
export class OfferCoachService {
  constructor(private readonly prisma: PrismaService, private readonly approvals: ApprovalsService) {}

  private async bandZone(db: Db, artistId: string) {
    const row = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    return knownIanaTimeZone(row?.timezone);
  }

  private async checks(db: Db, artistId: string, records: OfferSource[], now: Date, options: { forecast?: boolean } = {}) {
    if (!records.length) return [];
    const scopes = await loadOfferContexts(db, artistId, records, now, options);
    return records.map((record, index): Omit<OfferCheckView, "draftWaiting"> => {
      const { context, notes, forecast } = scopes[index]!;
      const input = { ...context, terms: record.terms, timezoneUncertain: record.timezoneUncertain };
      const evaluation = evaluateOffer(input);
      evaluation.assumptions.push(...notes);
      const timing = record.date ? showDateTiming(record.date, now, record.calendarZone) : "current";
      if (timing === "uncertain") evaluation.assumptions.push(OFFER_DATE_UNCERTAIN);
      const expired = timing === "passed";
      if (expired) {
        evaluation.risks.push("The recorded show date has passed.");
        evaluation.nextStep = { kind: "clarify", question: "date" };
      }
      const counters = expired ? { status: "unavailable" as const, reason: "The recorded show date has passed." }
        : counterOffers(input, evaluation, forecast);
      // Counter amounts never depend on the forecast, so they can be versioned; the recommendation can, so it is not.
      const counterAmounts = counters.status === "ready" ? counters.options.map(({ tier, amountMinor }) => [tier, amountMinor]) : counters.reason;
      const version = createHash("sha256").update(JSON.stringify({
        record, nextStep: evaluation.nextStep, verdict: evaluation.verdict, takeHome: evaluation.takeHome, counterAmounts
      })).digest("hex");
      return {
        id: record.id, source: record.source, evaluation, version,
        draftBlocked: record.blocked ?? (expired ? "The recorded show date has passed." : null),
        // Internal read-only view only. Not in the version hash and never passed to offerCoachDraft.
        forecast,
        counters
      };
    });
  }

  async list(artistId: string, now = new Date()): Promise<OfferCheckView[]> {
    const db = this.prisma.client;
    const bandZone = await this.bandZone(db, artistId);
    const [replies, deals, agentRecords, pending] = await Promise.all([
      db.bookingReply.findMany({ where: campaignOfferWhere(artistId), include: campaignOfferInclude, orderBy: recentReplyOrder, take: 200 }),
      db.dealOffer.findMany({
        where: { artistId, status: { in: [...OPEN_DEAL_STATUSES] } },
        include: dealOfferInclude, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 50
      }),
      agentOfferSources(db, artistId, bandZone),
      db.approvalRequest.findMany({
        where: { artistId, actionType: { in: offerApprovalTypes }, status: { in: [...openApproval] } }, select: { payload: true }
      })
    ]);
    const latest = new Map<string, CampaignOfferRow>();
    for (const reply of replies) {
      if (!latest.has(threadKey(reply))) latest.set(threadKey(reply), reply);
    }
    const sources = [...latest.values()].flatMap((reply) => campaignOfferSource(reply, bandZone) ?? []);
    const byId = new Map(sources.map((record) => [record.id, record]));
    const fetched = new Map(replies.map((reply) => [reply.id, reply]));
    const linked = async (deal: DealOfferRow): Promise<LinkedReply> => {
      const replyId = dealReplyId(deal);
      if (!replyId) return { source: null, superseded: false };
      const reply = fetched.get(replyId);
      if (!reply) return this.linkedReply(db, artistId, replyId, bandZone, false);
      // Replies are fetched newest first, so anything newer in this reply's thread was fetched too.
      return latest.get(threadKey(reply))?.id === reply.id ? { source: byId.get(reply.id) ?? null, superseded: false } : { source: null, superseded: true };
    };
    const dealRecords = (await Promise.all(deals.map(async (deal) => {
      const { source, superseded } = await linked(deal);
      return dealOfferSource(deal, source, bandZone, superseded);
    }))).flatMap((record) => record ?? []);
    const dealReplies = new Set(dealRecords.map((record) => record.campaignReplyId).filter(Boolean));
    const records = [...dealRecords, ...sources.filter((record) => !dealReplies.has(record.id)), ...agentRecords];
    const waiting = new Set(pending.flatMap((row) => openKeys(row.payload)));
    const [optOutRows, optedOutVenues, dncVenues] = await Promise.all([
      db.bookingOptOut.findMany({ where: { artistId, NOT: { source: "bounce" } }, select: { kind: true, value: true } }),
      optedOutVenueIds(db, artistId),
      db.venue.findMany({ where: { artistId, doNotContact: true }, select: { id: true } })
    ]);
    const optOuts = optOutRows.map(({ kind, value }) => ({ kind, value }));
    const doNotContactIds = new Set(dncVenues.map((row) => row.id));
    const contactOf = (record: OfferSource) => {
      const venueId = record.venue?.id ?? record.contactVenueId;
      return {
        doNotContact: Boolean(venueId && doNotContactIds.has(venueId)),
        optedOut: Boolean((record.to && isBookingOptedOut(record.to, optOuts)) || (venueId && optedOutVenues.has(venueId)))
      };
    };
    const views = (await this.checks(db, artistId, records, now)).map((check, index) => {
      const record = records[index]!;
      const contact = contactOf(record);
      const block = offerContactBlock(contact);
      return { ...check, ...contact, title: record.title, opportunityId: record.opportunityId,
        draftBlocked: check.draftBlocked ?? block?.reason ?? null,
        draftWaiting: waiting.has(checkKey(record)) ||
        Boolean(record.providerMessageId && waiting.has(messageKey(record.providerMessageId))) };
    });
    // One move per offer from the shared brain; same-night rivals are compared across every open offer.
    const key = (view: (typeof views)[number]) => `${view.source}:${view.id}`;
    const moves = offerMoves(views.map((view) => ({ ...view, id: key(view) })));
    // The forecast asks for unsettled past shows only when it cannot forecast yet. Never in a draft.
    const settle = views.some((view) => view.forecast?.status === "not_enough")
      ? await loadUnsettledShows(db, artistId, now, bandZone) : null;
    return views.map((view) => ({ ...view, move: moves[key(view)]!, forecastSettle: view.forecast?.status === "not_enough" ? settle : null }));
  }

  /**
   * The reply as an offer while it is the newest message in its thread. An archived or declined reply
   * gives no offer but is not superseded; only a newer message in the thread supersedes it.
   */
  private async linkedReply(db: Db, artistId: string, id: string, bandZone: string | null, lock: boolean): Promise<LinkedReply> {
    if (lock) {
      const locked = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingReply" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
      if (!locked.length) return { source: null, superseded: true };
    }
    const where = campaignOfferWhere(artistId);
    const reply = await db.bookingReply.findFirst({ where: { ...where, id }, include: campaignOfferInclude });
    if (!reply) return { source: null, superseded: true };
    const latest = await db.bookingReply.findFirst({
      where: { ...where, recipientId: reply.recipientId, providerThreadId: reply.providerThreadId },
      orderBy: recentReplyOrder, select: { id: true }
    });
    return latest?.id === id ? { source: campaignOfferSource(reply, bandZone), superseded: false } : { source: null, superseded: true };
  }

  private async lockSource(db: Db, artistId: string, source: OfferCheckSource, id: string, bandZone: string | null) {
    if (source === "campaign") return (await this.linkedReply(db, artistId, id, bandZone, true)).source;
    if (source === "agent") {
      const result = await lockAgentOffer(db, artistId, id, bandZone);
      if (result.tracked) throw new ConflictException("This offer is in Tracked replies. Open it there to prepare a draft.");
      return result.source;
    }
    const locked = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "DealOffer" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) return null;
    const deal = await db.dealOffer.findFirst({ where: { id, artistId }, include: dealOfferInclude });
    if (!deal) return null;
    const replyId = dealReplyId(deal);
    const { source: original, superseded } = replyId
      ? await this.linkedReply(db, artistId, replyId, bandZone, true)
      : { source: null, superseded: false };
    return dealOfferSource(deal, original, bandZone, superseded);
  }

  /** One pending approval, with the draft and its money-review flag stored together. */
  async prepare(artistId: string, source: OfferCheckSource, id: string, version: string, actor: Actor, now = new Date()) {
    return this.prepareDraft(artistId, source, id, version, actor, now, null);
  }

  /**
   * The chosen counter tier as one pending approval. The amount is recomputed here from the locked offer,
   * never taken from the client, and only that amount is written into the draft. Nothing is sent.
   */
  async prepareCounter(artistId: string, source: OfferCheckSource, id: string, version: string, tier: CounterTier, actor: Actor, now = new Date()) {
    return this.prepareDraft(artistId, source, id, version, actor, now, tier);
  }

  private async prepareDraft(
    artistId: string, source: OfferCheckSource, id: string, version: string, actor: Actor, now: Date, tier: CounterTier | null
  ) {
    return this.prisma.client.$transaction(async (db) => {
      const bandZone = await this.bandZone(db, artistId);
      const record = await this.lockSource(db, artistId, source, id, bandZone);
      if (!record) throw new NotFoundException("The current offer could not be found. Refresh Booking Inbox.");
      // The forecast is not in the version and never feeds the draft, so prepare skips its past-show read.
      const [check] = await this.checks(db, artistId, [record], now, { forecast: false });
      if (!check || version !== check.version) throw new ConflictException("The offer check changed. Refresh it before preparing a draft.");
      if (check.draftBlocked || !record.to) throw new BadRequestException(check.draftBlocked ?? "The venue has no contact email.");
      let counter: { tier: CounterTier; amountMinor: number } | null = null;
      if (tier) {
        const counters = check.counters;
        if (counters?.status !== "ready") throw new BadRequestException(counters?.reason ?? "This offer has no counter options.");
        const option = counters.options.find((row) => row.tier === tier);
        if (!option) throw new BadRequestException("Choose a safe, target or stretch counter.");
        counter = { tier, amountMinor: option.amountMinor };
      }
      const draft = counter ? counterOfferDraft(check.evaluation, counter.amountMinor, record.subject) : offerCoachDraft(check.evaluation, record.subject);
      if (!draft) throw new BadRequestException("This offer has no suggested counter or question.");
      const agent = record.source === "agent";
      const spec = offerCoachApproval({
        title: record.title, agent, key: checkKey(record), version: check.version, opportunityId: record.opportunityId,
        replyLink: agent ? { replyId: record.id } : record.campaignReplyId ? { bookingReplyId: record.campaignReplyId } : {},
        providerMessageId: record.providerMessageId,
        draft: {
          ...(record.venue ? { venueId: record.venue.id } : {}),
          message: { ...draft, to: record.to, ...(record.threadId ? { threadId: record.threadId } : {}) }
        },
        counter, actor
      });
      const { payload } = spec;

      if (record.providerMessageId) {
        // A reply can enter both inboxes while its first review is being created.
        const messageLock = `offer-coach:${artistId}:${record.providerMessageId}`;
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${messageLock}, 0))`;
      }
      if (agent && record.recipientId) await assertRecipientsContactable(db, artistId, [record.recipientId]);
      await assertVenuesContactable(db, artistId, [record.contactVenueId]);
      await assertOutboundStillContactable(db, artistId, { opportunityId: record.opportunityId, payload }, payload);
      const waiting = await db.approvalRequest.findFirst({
        where: {
          artistId, actionType: { in: offerApprovalTypes }, status: { in: [...openApproval] },
          OR: [
            { payload: { path: ["offerCoachKey"], equals: checkKey(record) } },
            ...(record.providerMessageId ? [{ payload: { path: ["offerCoachMessageId"], equals: record.providerMessageId } }] : []),
            ...(agent ? [{ payload: { path: ["replyId"], equals: record.id } }] : []),
            ...(record.source === "deal" ? [{ payload: { path: ["dealCounterFor"], equals: record.id } }] : []),
            ...(record.campaignReplyId ? [{ payload: { path: ["bookingReplyId"], equals: record.campaignReplyId } }] : [])
          ]
        },
        select: { id: true, payload: true }
      });
      if (waiting) {
        const open = asObject(waiting.payload);
        if (open.offerCoachVersion === check.version && (open.counterTier ?? null) === tier) return { approvalId: waiting.id, reused: true };
        throw new ConflictException("A draft is already waiting for this offer in Approvals.");
      }

      const [approval] = await this.approvals.createMany(artistId, [spec], { tx: db });
      if (!approval) throw new ConflictException("The offer draft could not be prepared.");
      return { approvalId: approval.id, reused: false };
    }, { timeout: 15000 });
  }
}
