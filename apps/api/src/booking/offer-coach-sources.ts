import { bookingOptOutSchema, isLoggedReplyThread, isOpenDealStatus, knownIanaTimeZone, offerCalendarDay, readCampaignReply, readOfferTerms, type OfferTerms, type OfferCheckSource } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { offerVenueSelect, type OfferContextSource } from "./offer-coach-context";

const contactSelect = { artistId: true, email: true, venueId: true } satisfies Prisma.ContactSelect;
const opportunitySelect = {
  id: true, artistId: true, stage: true, targetDate: true, venue: { select: offerVenueSelect },
  event: { select: { id: true, artistId: true, timezone: true } }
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
  event: { select: { id: true, artistId: true, timezone: true, venue: { select: offerVenueSelect } } },
  opportunity: { select: opportunitySelect },
  // The newest memo written from a venue reply, whether a person started the deal from it or reply sync tracked it.
  memos: {
    where: { OR: [{ termsSnapshot: { path: ["source"], equals: "reply" } }, { termsSnapshot: { path: ["source"], equals: "tracked_reply" } }] },
    orderBy: { version: "desc" }, take: 1, select: { termsSnapshot: true }
  }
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
  /** Zone used to decide whether the show date has passed. Null when neither the event nor the band has one. */
  calendarZone: string | null;
  /** A clock time was read without a zone, so the night may be a day off. */
  timezoneUncertain: boolean;
};

const nonOffers = new Set(["not_booking", "wrong_contact", "opt_out", "out_of_office", "auto_reply", "bounce"]);
const sameBand = <T extends { artistId: string }>(artistId: string, linked: T | null | undefined) => linked?.artistId === artistId ? linked : null;
function normalizeEmail(value: string | null | undefined) {
  const parsed = bookingOptOutSchema.safeParse({ kind: "email", value: value?.trim().toLowerCase() });
  return parsed.success ? parsed.data.value : null;
}
const blockedStage = (stage: string | undefined) => stage === "closed" || stage === "confirmed";

function datedOffer(value: Date | string | null | undefined, eventZone: string | null | undefined, bandZone: string | null | undefined) {
  const clockZone = knownIanaTimeZone(eventZone) ?? knownIanaTimeZone(bandZone);
  const calendar = offerCalendarDay(value, clockZone);
  return {
    date: calendar.day,
    calendarZone: knownIanaTimeZone(bandZone) ?? knownIanaTimeZone(eventZone),
    timezoneUncertain: Boolean(calendar.day && calendar.timezoneUncertain)
  };
}

export function campaignOfferWhere(artistId: string) {
  return { artistId, recipient: { campaign: { artistId }, prospect: { artistId } } } satisfies Prisma.BookingReplyWhereInput;
}

function replySnapshot(deal: DealOfferRow) {
  const snapshot = deal.memos[0]?.termsSnapshot;
  return snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : null;
}

/** The venue reply the deal's current terms came from. */
export function dealReplyId(deal: DealOfferRow) {
  const snapshot = replySnapshot(deal);
  return (snapshot?.source === "reply" || snapshot?.source === "tracked_reply") && typeof snapshot.replyId === "string" ? snapshot.replyId : null;
}

export function campaignOfferSource(reply: CampaignOfferRow, bandZone?: string | null): OfferSource | null {
  if (reply.processingStatus === "archived" || reply.intent === "decline" || reply.intent === "out_of_office") return null;
  const { artistId, recipient } = reply;
  const text = reply.analysisMode === "logged" ? reply.summary ?? reply.snippet : reply.snippet;
  const reviewed = reply.analysisMode === "logged" || reply.termsAppliedAt !== null;
  const terms = readOfferTerms({
    text, conditions: reviewed ? reply.materialConditions : null, recordedFeeMinor: reply.proposedFeeMinor,
    recordedCurrency: reply.proposedCurrency, indicatedOffer: reply.intent === "offer",
    reviewedFee: reviewed
  });
  if (!terms) return null;
  const reading = text ? readCampaignReply({ fromEmail: reply.fromEmail, subject: reply.subject ?? "", body: text, receivedAt: reply.receivedAt }) : null;
  if (reading?.needsScheduleReview) return null;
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
  const event = sameBand(artistId, opportunity?.event);
  const dated = datedOffer(reply.proposedDate ?? reading?.proposedDate ?? opportunity?.targetDate, event?.timezone, bandZone);
  const date = (reading?.offeredDates.length ?? 0) > 1 && !reply.termsAppliedAt ? null : dated.date;
  return {
    source: "campaign", id: reply.id, title: recipient.prospect.name, terms, currency: terms.currency,
    date, calendarZone: dated.calendarZone, timezoneUncertain: Boolean(date && dated.timezoneUncertain),
    venue, eventId: event?.id ?? null,
    opportunityId: opportunity?.id ?? null, subject: logged ? null : reply.subject, to,
    threadId: isLoggedReplyThread(reply.providerThreadId) ? null : reply.providerThreadId,
    providerMessageId: reply.providerMessageId, campaignReplyId: reply.id, recipientId: reply.recipientId, contactVenueId: contact?.venueId ?? null, blocked
  };
}

/**
 * `original` is the deal's reply while it is still the newest message in its thread and still reads as an offer.
 * `superseded` means a newer message arrived in that thread, so the recorded terms may be out of date.
 */
export function dealOfferSource(deal: DealOfferRow, original: OfferSource | null, bandZone: string | null | undefined, superseded: boolean): OfferSource | null {
  if (!isOpenDealStatus(deal.status)) return null;
  const { artistId } = deal;
  const opportunity = sameBand(artistId, deal.opportunity);
  const contact = sameBand(artistId, deal.contact);
  const event = sameBand(artistId, deal.event);
  const snapshot = replySnapshot(deal);
  const firstOffer = snapshot?.offer;
  const eventZone = event?.timezone ?? opportunity?.event?.timezone;
  const dated = datedOffer(deal.performanceDate, eventZone, bandZone);
  const dealDate = dated.date;
  const edited = firstOffer && typeof firstOffer === "object" && !Array.isArray(firstOffer) && (
    firstOffer.feeMinor !== deal.offerAmountMinor || firstOffer.currency !== deal.currency.toUpperCase() ||
    firstOffer.date !== dealDate || snapshot?.terms !== deal.terms
  );
  const recorded = readOfferTerms({
    conditions: deal.terms, recordedFeeMinor: deal.offerAmountMinor, recordedCurrency: deal.currency, indicatedOffer: true
  })!;
  const terms = original && !edited ? original.terms : recorded;
  const hasMissingReply = superseded && !original;
  const dealEmail = normalizeEmail(deal.buyerEmail ?? contact?.email);
  const to = original?.to ?? dealEmail;
  const recipientChanged = original?.to && dealEmail && original.to !== dealEmail;
  return {
    source: "deal", id: deal.id, title: deal.title, terms: hasMissingReply ? { ...terms, kind: "unclear", guaranteeMinor: null, unclear: "terms" } : terms,
    currency: terms.currency,
    date: original && !edited ? original.date : dealDate,
    calendarZone: original && !edited ? original.calendarZone : dated.calendarZone,
    timezoneUncertain: original && !edited ? original.timezoneUncertain : Boolean((original && !edited ? original.date : dealDate) && dated.timezoneUncertain),
    to,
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
