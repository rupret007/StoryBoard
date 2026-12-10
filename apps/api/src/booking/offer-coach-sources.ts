import { bookingOptOutSchema, dealDay, isLoggedReplyThread, isOpenDealStatus, readCampaignReply, readOfferTerms, type OfferTerms, type OfferCheckSource } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { offerVenueSelect, type OfferContextSource } from "./offer-coach-context";

const contactSelect = { artistId: true, email: true, venueId: true } satisfies Prisma.ContactSelect;
const opportunitySelect = {
  id: true, artistId: true, stage: true, targetDate: true, venue: { select: offerVenueSelect },
  event: { select: { id: true, artistId: true } }
} satisfies Prisma.BookingOpportunitySelect;

export const campaignOfferInclude = {
  opportunity: { select: opportunitySelect },
  recipient: { select: {
    contact: { select: contactSelect },
    opportunity: { select: opportunitySelect },
    prospect: { select: { name: true, artistId: true, venue: { select: offerVenueSelect }, opportunity: { select: opportunitySelect } } }
  } }
} satisfies Prisma.BookingReplyInclude;

export const dealOfferInclude = {
  contact: { select: contactSelect },
  event: { select: { id: true, artistId: true, venue: { select: offerVenueSelect } } },
  opportunity: { select: opportunitySelect },
  memos: { orderBy: { version: "asc" }, take: 1, select: { termsSnapshot: true } }
} satisfies Prisma.DealOfferInclude;

export const recentReplyOrder = [{ receivedAt: "desc" }, { id: "asc" }] satisfies Prisma.BookingReplyOrderByWithRelationInput[];
export type CampaignOfferRow = Prisma.BookingReplyGetPayload<{ include: typeof campaignOfferInclude }>;
export type DealOfferRow = Prisma.DealOfferGetPayload<{ include: typeof dealOfferInclude }>;
export type OfferSource = OfferContextSource & {
  source: OfferCheckSource;
  id: string;
  title: string;
  terms: OfferTerms;
  subject: string | null;
  to: string | null;
  threadId: string | null;
  providerMessageId: string | null;
  campaignReplyId: string | null;
  recipientId: string | null;
  contactVenueId: string | null;
  blocked: string | null;
};

const nonOffers = new Set(["not_booking", "wrong_contact", "opt_out", "out_of_office", "auto_reply", "bounce"]);
const sameBand = <T extends { artistId: string }>(artistId: string, linked: T | null | undefined) => linked?.artistId === artistId ? linked : null;
function normalizeEmail(value: string | null | undefined) {
  const parsed = bookingOptOutSchema.safeParse({ kind: "email", value: value?.trim().toLowerCase() });
  return parsed.success ? parsed.data.value : null;
}
const blockedStage = (stage: string | undefined) => stage === "closed" || stage === "confirmed";

export function campaignOfferWhere(artistId: string) {
  return { artistId, recipient: { campaign: { artistId }, prospect: { artistId } } } satisfies Prisma.BookingReplyWhereInput;
}

function originSnapshot(deal: DealOfferRow) {
  const snapshot = deal.memos[0]?.termsSnapshot;
  return snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : null;
}

export function dealOriginReplyId(deal: DealOfferRow) {
  const snapshot = originSnapshot(deal);
  return snapshot?.source === "reply" && typeof snapshot.replyId === "string" ? snapshot.replyId : null;
}

export function campaignOfferSource(reply: CampaignOfferRow): OfferSource | null {
  if (reply.processingStatus === "archived" || reply.intent === "decline" || reply.intent === "out_of_office") return null;
  const { artistId, recipient } = reply;
  const text = reply.analysisMode === "logged" ? reply.summary ?? reply.snippet : reply.snippet;
  const terms = readOfferTerms({
    text, conditions: reply.materialConditions, recordedFeeMinor: reply.proposedFeeMinor,
    recordedCurrency: reply.proposedCurrency, indicatedOffer: reply.intent === "offer",
    reviewedFee: reply.analysisMode === "logged" || reply.termsAppliedAt !== null
  });
  if (!terms) return null;
  const reading = text ? readCampaignReply({ fromEmail: reply.fromEmail, subject: reply.subject ?? "", body: text, receivedAt: reply.receivedAt }) : null;
  if (reading && nonOffers.has(reading.kind) && reply.analysisMode !== "logged") return null;

  const opportunity = sameBand(artistId, reply.opportunity) ?? sameBand(artistId, recipient.opportunity) ?? sameBand(artistId, recipient.prospect.opportunity);
  const contact = sameBand(artistId, recipient.contact);
  const venue = sameBand(artistId, opportunity?.venue) ?? sameBand(artistId, recipient.prospect.venue);
  const to = normalizeEmail(contact?.email);
  const from = normalizeEmail(reply.fromEmail);
  const logged = reply.analysisMode === "logged";
  const blocked = blockedStage(opportunity?.stage) ? "This booking is already closed or confirmed."
    : !to ? "Add the venue’s contact email before preparing a draft."
    : !logged && from !== to ? "The reply came from a different address. Verify the venue contact before drafting."
    : null;
  const date = (reading?.offeredDates.length ?? 0) > 1 && !reply.termsAppliedAt ? null
    : dealDay(reply.proposedDate ?? reading?.proposedDate ?? opportunity?.targetDate);
  return {
    source: "campaign", id: reply.id, title: recipient.prospect.name, terms, currency: terms.currency,
    date, venue, eventId: sameBand(artistId, opportunity?.event)?.id ?? null,
    opportunityId: opportunity?.id ?? null, subject: logged ? null : reply.subject, to,
    threadId: isLoggedReplyThread(reply.providerThreadId) ? null : reply.providerThreadId,
    providerMessageId: reply.providerMessageId, campaignReplyId: reply.id, recipientId: reply.recipientId, contactVenueId: contact?.venueId ?? null, blocked
  };
}

export function dealOfferSource(deal: DealOfferRow, original: OfferSource | null): OfferSource | null {
  if (!isOpenDealStatus(deal.status)) return null;
  const { artistId } = deal;
  const opportunity = sameBand(artistId, deal.opportunity);
  const contact = sameBand(artistId, deal.contact);
  const event = sameBand(artistId, deal.event);
  const snapshot = originSnapshot(deal);
  const firstOffer = snapshot?.offer;
  const dealDate = dealDay(deal.performanceDate);
  const edited = firstOffer && typeof firstOffer === "object" && !Array.isArray(firstOffer) && (
    firstOffer.feeMinor !== deal.offerAmountMinor || firstOffer.currency !== deal.currency.toUpperCase() ||
    firstOffer.date !== dealDate || snapshot?.terms !== deal.terms
  );
  const recorded = readOfferTerms({
    conditions: deal.terms, recordedFeeMinor: deal.offerAmountMinor, recordedCurrency: deal.currency, indicatedOffer: true
  })!;
  const terms = original && !edited ? original.terms : recorded;
  const hasMissingReply = Boolean(dealOriginReplyId(deal) && !original);
  const dealEmail = normalizeEmail(deal.buyerEmail ?? contact?.email);
  const to = original?.to ?? dealEmail;
  const recipientChanged = original?.to && dealEmail && original.to !== dealEmail;
  return {
    source: "deal", id: deal.id, title: deal.title, terms: hasMissingReply ? { ...terms, kind: "unclear", guaranteeMinor: null, unclear: "terms" } : terms,
    currency: terms.currency, date: original && !edited ? original.date : dealDate, to,
    venue: sameBand(artistId, opportunity?.venue) ?? sameBand(artistId, event?.venue) ?? original?.venue ?? null,
    eventId: event?.id ?? sameBand(artistId, opportunity?.event)?.id ?? original?.eventId ?? null,
    opportunityId: opportunity?.id ?? original?.opportunityId ?? null,
    subject: original?.subject ?? null, threadId: original?.threadId ?? null,
    providerMessageId: original?.providerMessageId ?? null, campaignReplyId: original?.campaignReplyId ?? null,
    recipientId: original?.recipientId ?? null, contactVenueId: contact?.venueId ?? original?.contactVenueId ?? null,
    blocked: hasMissingReply ? "Open the latest venue reply to review its current terms."
      : recipientChanged ? "The deal contact differs from the reply. Verify the venue contact before drafting."
      : original?.blocked ?? (blockedStage(opportunity?.stage) ? "This booking is already closed or confirmed."
        : !to ? "Add the venue’s contact email before preparing a draft." : null)
  };
}
