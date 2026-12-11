import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { evaluateOffer, knownIanaTimeZone, OFFER_DATE_UNCERTAIN, OPEN_DEAL_STATUSES, showDateTiming, type OfferCheckView, type OfferCheckSource } from "@storyboard/shared";
import { createHash } from "node:crypto";
import { ApprovalsService } from "../approvals/approvals.service";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { agentOfferSources, lockAgentOffer } from "./offer-coach-agent";
import { loadOfferContexts } from "./offer-coach-context";
import { OFFER_COACH_REVIEW, offerCoachDraft } from "./offer-coach-draft";
import {
  campaignOfferInclude, campaignOfferSource, campaignOfferWhere, dealOfferInclude, dealOfferSource, dealOriginReplyId, recentReplyOrder,
  type CampaignOfferRow, type OfferSource
} from "./offer-coach-sources";
import { assertOutboundStillContactable, assertRecipientsContactable, assertVenuesContactable } from "./venue-do-not-contact";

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
    ...(typeof value.offerCoachMessageId === "string" ? [messageKey(value.offerCoachMessageId)] : [])
  ];
}

@Injectable()
export class OfferCoachService {
  constructor(private readonly prisma: PrismaService, private readonly approvals: ApprovalsService) {}

  private async bandZone(db: Db, artistId: string) {
    const row = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    return knownIanaTimeZone(row?.timezone);
  }

  private async checks(db: Db, artistId: string, records: OfferSource[], now: Date) {
    if (!records.length) return [];
    const scopes = await loadOfferContexts(db, artistId, records, now);
    return records.map((record, index): Omit<OfferCheckView, "draftWaiting"> => {
      const { context, notes } = scopes[index]!;
      const evaluation = evaluateOffer({ ...context, terms: record.terms, timezoneUncertain: record.timezoneUncertain });
      evaluation.assumptions.push(...notes);
      const timing = record.date ? showDateTiming(record.date, now, record.calendarZone) : "current";
      if (timing === "uncertain") evaluation.assumptions.push(OFFER_DATE_UNCERTAIN);
      const expired = timing === "passed";
      if (expired) {
        evaluation.risks.push("The recorded show date has passed.");
        evaluation.nextStep = { kind: "clarify", question: "date" };
      }
      const version = createHash("sha256").update(JSON.stringify({ record, nextStep: evaluation.nextStep, verdict: evaluation.verdict, takeHome: evaluation.takeHome })).digest("hex");
      return {
        id: record.id, source: record.source, evaluation, version,
        draftBlocked: record.blocked ?? (expired ? "The recorded show date has passed." : null)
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
    const dealRecords = deals.flatMap((deal) => dealOfferSource(deal, byId.get(dealOriginReplyId(deal) ?? "") ?? null, bandZone) ?? []);
    const dealReplies = new Set(dealRecords.map((record) => record.campaignReplyId).filter(Boolean));
    const records = [...dealRecords, ...sources.filter((record) => !dealReplies.has(record.id)), ...agentRecords];
    const waiting = new Set(pending.flatMap((row) => openKeys(row.payload)));
    return (await this.checks(db, artistId, records, now)).map((check, index) => {
      const record = records[index]!;
      return { ...check, draftWaiting: waiting.has(checkKey(record)) ||
        Boolean(record.providerMessageId && waiting.has(messageKey(record.providerMessageId))) };
    });
  }

  private async latestReply(db: Db, artistId: string, id: string, bandZone: string | null) {
    const locked = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingReply" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) return null;
    const where = campaignOfferWhere(artistId);
    const reply = await db.bookingReply.findFirst({ where: { ...where, id }, include: campaignOfferInclude });
    if (!reply) return null;
    const latest = await db.bookingReply.findFirst({
      where: { ...where, recipientId: reply.recipientId, providerThreadId: reply.providerThreadId },
      orderBy: recentReplyOrder, select: { id: true }
    });
    return latest?.id === id ? campaignOfferSource(reply, bandZone) : null;
  }

  private async lockSource(db: Db, artistId: string, source: OfferCheckSource, id: string, bandZone: string | null) {
    if (source === "campaign") return this.latestReply(db, artistId, id, bandZone);
    if (source === "agent") {
      const result = await lockAgentOffer(db, artistId, id, bandZone);
      if (result.tracked) throw new ConflictException("This offer is in Tracked replies. Open it there to prepare a draft.");
      return result.source;
    }
    const locked = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "DealOffer" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) return null;
    const deal = await db.dealOffer.findFirst({ where: { id, artistId }, include: dealOfferInclude });
    if (!deal) return null;
    const replyId = dealOriginReplyId(deal);
    return dealOfferSource(deal, replyId ? await this.latestReply(db, artistId, replyId, bandZone) : null, bandZone);
  }

  /** One pending approval, with the draft and its money-review flag stored together. */
  async prepare(artistId: string, source: OfferCheckSource, id: string, version: string, actor: Actor, now = new Date()) {
    return this.prisma.client.$transaction(async (db) => {
      const bandZone = await this.bandZone(db, artistId);
      const record = await this.lockSource(db, artistId, source, id, bandZone);
      if (!record) throw new NotFoundException("The current offer could not be found. Refresh Booking Inbox.");
      const [check] = await this.checks(db, artistId, [record], now);
      if (!check || version !== check.version) throw new ConflictException("The offer check changed. Refresh it before preparing a draft.");
      if (check.draftBlocked || !record.to) throw new BadRequestException(check.draftBlocked ?? "The venue has no contact email.");
      const draft = offerCoachDraft(check.evaluation, record.subject);
      if (!draft) throw new BadRequestException("This offer has no suggested counter or question.");
      const draftItem = {
        ...(record.venue ? { venueId: record.venue.id } : {}),
        message: { ...draft, to: record.to, ...(record.threadId ? { threadId: record.threadId } : {}) }
      };
      const agent = record.source === "agent";
      const replyLink = agent ? { replyId: record.id }
        : record.campaignReplyId ? { bookingReplyId: record.campaignReplyId } : {};
      const payload = {
        ...replyLink,
        ...(record.providerMessageId ? { offerCoachMessageId: record.providerMessageId } : {}),
        offerCoachKey: checkKey(record),
        offerCoachVersion: check.version,
        moneyTermsReview: true,
        drafts: [draftItem]
      };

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
            ...(record.campaignReplyId ? [{ payload: { path: ["bookingReplyId"], equals: record.campaignReplyId } }] : [])
          ]
        },
        select: { id: true, payload: true }
      });
      if (waiting) {
        if (asObject(waiting.payload).offerCoachVersion === check.version) return { approvalId: waiting.id, reused: true };
        throw new ConflictException("A draft is already waiting for this offer in Approvals.");
      }

      const [approval] = await this.approvals.createMany(artistId, [{
        title: `${OFFER_COACH_REVIEW} · ${record.title}`,
        actionType: agent ? "booking_agent_reply_review" : "outbound_email_batch",
        status: "pending", payload, opportunityId: record.opportunityId,
        proposedBy: actor.actorLabel, actorOperatorId: actor.actorOperatorId
      }], { tx: db });
      if (!approval) throw new ConflictException("The offer draft could not be prepared.");
      return { approvalId: approval.id, reused: false };
    }, { timeout: 15000 });
  }
}
