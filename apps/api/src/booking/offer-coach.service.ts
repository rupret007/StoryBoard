import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { bandToday, evaluateOffer, OPEN_DEAL_STATUSES, type OfferCheckView, type OfferCheckSource } from "@storyboard/shared";
import { createHash } from "node:crypto";
import { ApprovalsService } from "../approvals/approvals.service";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { loadOfferContexts } from "./offer-coach-context";
import { OFFER_COACH_REVIEW, offerCoachDraft } from "./offer-coach-draft";
import {
  campaignOfferInclude, campaignOfferSource, campaignOfferWhere, dealOfferInclude, dealOfferSource, dealOriginReplyId, recentReplyOrder,
  type CampaignOfferRow, type OfferSource
} from "./offer-coach-sources";
import { assertOutboundStillContactable, assertVenuesContactable } from "./venue-do-not-contact";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };
const openApproval = ["proposed", "pending", "approved"] as const;
const checkKey = (record: OfferSource) => record.campaignReplyId ? `campaign:${record.campaignReplyId}` : `${record.source}:${record.id}`;
const threadKey = (reply: CampaignOfferRow) => `${reply.recipientId}:\0${reply.providerThreadId}`;

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function openKeys(payload: unknown) {
  const value = asObject(payload);
  return [
    ...(typeof value.offerCoachKey === "string" ? [value.offerCoachKey] : []),
    ...(typeof value.bookingReplyId === "string" ? [`campaign:${value.bookingReplyId}`] : [])
  ];
}

@Injectable()
export class OfferCoachService {
  constructor(private readonly prisma: PrismaService, private readonly approvals: ApprovalsService) {}

  private async checks(db: Db, artistId: string, records: OfferSource[], now: Date) {
    if (!records.length) return [];
    const [scopes, zone] = await Promise.all([
      loadOfferContexts(db, artistId, records, now),
      db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } })
    ]);
    const today = bandToday(now, zone?.timezone ?? "America/Chicago");
    return records.map((record, index): Omit<OfferCheckView, "draftWaiting"> => {
      const { context, notes } = scopes[index]!;
      const evaluation = evaluateOffer({ ...context, terms: record.terms });
      evaluation.assumptions.push(...notes);
      const expired = Boolean(record.date && record.date < today);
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
    const [replies, deals, pending] = await Promise.all([
      db.bookingReply.findMany({ where: campaignOfferWhere(artistId), include: campaignOfferInclude, orderBy: recentReplyOrder, take: 200 }),
      db.dealOffer.findMany({
        where: { artistId, status: { in: [...OPEN_DEAL_STATUSES] } },
        include: dealOfferInclude, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 50
      }),
      db.approvalRequest.findMany({
        where: { artistId, actionType: "outbound_email_batch", status: { in: [...openApproval] } }, select: { payload: true }
      })
    ]);
    const latest = new Map<string, CampaignOfferRow>();
    for (const reply of replies) {
      if (!latest.has(threadKey(reply))) latest.set(threadKey(reply), reply);
    }
    const sources = [...latest.values()].flatMap((reply) => campaignOfferSource(reply) ?? []);
    const byId = new Map(sources.map((record) => [record.id, record]));
    const dealRecords = deals.flatMap((deal) => dealOfferSource(deal, byId.get(dealOriginReplyId(deal) ?? "") ?? null) ?? []);
    const dealReplies = new Set(dealRecords.map((record) => record.campaignReplyId).filter(Boolean));
    const records = [...dealRecords, ...sources.filter((record) => !dealReplies.has(record.id))];
    const waiting = new Set(pending.flatMap((row) => openKeys(row.payload)));
    return (await this.checks(db, artistId, records, now)).map((check, index) => ({
      ...check, draftWaiting: waiting.has(checkKey(records[index]!))
    }));
  }

  private async latestReply(db: Db, artistId: string, id: string) {
    const locked = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingReply" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) return null;
    const where = campaignOfferWhere(artistId);
    const reply = await db.bookingReply.findFirst({ where: { ...where, id }, include: campaignOfferInclude });
    if (!reply) return null;
    const latest = await db.bookingReply.findFirst({
      where: { ...where, recipientId: reply.recipientId, providerThreadId: reply.providerThreadId },
      orderBy: recentReplyOrder, select: { id: true }
    });
    return latest?.id === id ? campaignOfferSource(reply) : null;
  }

  private async lockSource(db: Db, artistId: string, source: OfferCheckSource, id: string) {
    if (source === "campaign") return this.latestReply(db, artistId, id);
    const locked = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "DealOffer" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
    if (!locked.length) return null;
    const deal = await db.dealOffer.findFirst({ where: { id, artistId }, include: dealOfferInclude });
    if (!deal) return null;
    const replyId = dealOriginReplyId(deal);
    return dealOfferSource(deal, replyId ? await this.latestReply(db, artistId, replyId) : null);
  }

  /** One pending approval, with the draft and its money-review flag stored together. */
  async prepare(artistId: string, source: OfferCheckSource, id: string, version: string, actor: Actor, now = new Date()) {
    return this.prisma.client.$transaction(async (db) => {
      const record = await this.lockSource(db, artistId, source, id);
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
      const bookingReply = record.campaignReplyId ? { bookingReplyId: record.campaignReplyId } : {};
      const payload = {
        ...bookingReply,
        offerCoachKey: checkKey(record),
        offerCoachVersion: check.version,
        moneyTermsReview: true,
        drafts: [draftItem]
      };

      await assertVenuesContactable(db, artistId, [record.contactVenueId]);
      await assertOutboundStillContactable(db, artistId, { opportunityId: record.opportunityId, payload }, payload);
      const waiting = await db.approvalRequest.findFirst({
        where: {
          artistId, actionType: "outbound_email_batch", status: { in: [...openApproval] },
          OR: [
            { payload: { path: ["offerCoachKey"], equals: checkKey(record) } },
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
        actionType: "outbound_email_batch", status: "pending", payload, opportunityId: record.opportunityId,
        proposedBy: actor.actorLabel, actorOperatorId: actor.actorOperatorId
      }], { tx: db });
      if (!approval) throw new ConflictException("The offer draft could not be prepared.");
      return { approvalId: approval.id, reused: false };
    }, { timeout: 15000 });
  }
}
