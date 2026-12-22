import { knownIanaTimeZone, offerCalendarDay, readCampaignReply, readOfferTerms } from "@storyboard/shared";
import { bookingContext } from "../booking-agent/negotiation";
import type { Prisma } from "../generated/prisma/client";
import { offerVenueSelect } from "./offer-coach-context";
import { campaignOfferWhere, type OfferSource } from "./offer-coach-sources";

type Db = Prisma.TransactionClient;
const agentInclude = { action: true } satisfies Prisma.BookingAgentReplyInclude;
type AgentReply = Prisma.BookingAgentReplyGetPayload<{ include: typeof agentInclude }>;

const current = new Set(["new", "pending_negotiation", "escalated"]);
const handled = new Set(["no", "opt_out", "out_of_office", "auto_reply", "bounce_hard", "bounce_soft", "unknown_empty"]);
const notOffers = new Set(["not_booking", "wrong_contact", "opt_out", "out_of_office", "auto_reply", "bounce"]);
const agentOrder = [
  { receivedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "asc" }
] satisfies Prisma.BookingAgentReplyOrderByWithRelationInput[];

function candidateTerms(reply: AgentReply) {
  if (!current.has(reply.status) || handled.has(reply.classification)) return null;
  return readOfferTerms({
    text: reply.snippet,
    indicatedOffer: reply.classification === "counter_offer" && reply.escalationReason === "money_or_contract"
  });
}

async function sourceFromReply(db: Db, reply: AgentReply, terms: NonNullable<ReturnType<typeof candidateTerms>>, bandZone?: string | null): Promise<OfferSource | null> {
  const { action, artistId, fromEmail } = reply;
  const reading = readCampaignReply({ fromEmail, subject: reply.subject, body: reply.snippet, receivedAt: reply.receivedAt ?? reply.createdAt });
  if (reading.needsScheduleReview || notOffers.has(reading.kind)) return null;
  const sameBand = action?.artistId === artistId;
  const context = sameBand && action ? await bookingContext(db, action) : null;
  const venue = context?.prospect.venueId ? await db.venue.findFirst({
    where: { id: context.prospect.venueId, artistId }, select: offerVenueSelect
  }) : null;
  const opportunity = context?.opportunity;
  const recipientMatches = sameBand && action?.status === "sent" && action.providerThreadId === reply.threadId &&
    Boolean(fromEmail.trim() && action.targetEmail === fromEmail.trim().toLowerCase());
  const blocked = !recipientMatches || !context || context.prospect.status === "disqualified"
    ? "Verify the venue contact before preparing a review draft."
    : opportunity?.stage === "closed" || opportunity?.stage === "confirmed"
      ? "This booking is already closed or confirmed." : null;
  const calendar = offerCalendarDay(reading.proposedDate ?? opportunity?.targetDate, bandZone);
  const date = reading.offeredDates.length > 1 ? null : calendar.day;

  return {
    source: "agent", id: reply.id, title: context?.prospect.name ?? "Booking Agent offer",
    terms, currency: terms.currency, date, calendarZone: knownIanaTimeZone(bandZone),
    timezoneUncertain: Boolean(date && calendar.timezoneUncertain),
    venue, eventId: opportunity?.event?.id ?? null,
    opportunityId: opportunity?.id ?? null, subject: reply.subject, to: recipientMatches ? action!.targetEmail : null,
    threadId: reply.threadId, providerMessageId: reply.providerMessageId, campaignReplyId: null,
    recipientId: context ? action?.recipientId ?? null : null, contactVenueId: venue?.id ?? null, blocked
  };
}

export async function agentOfferSources(db: Db, artistId: string, bandZone?: string | null): Promise<OfferSource[]> {
  const rows = await db.bookingAgentReply.findMany({ where: { artistId }, include: agentInclude, orderBy: agentOrder, take: 200 });
  const seen = new Set<string>();
  const candidates = rows.flatMap((reply) => {
    if (seen.has(reply.threadId)) return [];
    seen.add(reply.threadId);
    const terms = candidateTerms(reply);
    return terms ? [{ reply, terms }] : [];
  }).slice(0, 50);
  if (candidates.length === 0) return [];
  const tracked = new Set((await db.bookingReply.findMany({
    where: { ...campaignOfferWhere(artistId), providerMessageId: { in: candidates.map(({ reply }) => reply.providerMessageId) } },
    select: { providerMessageId: true }
  })).map(({ providerMessageId }) => providerMessageId));
  const checks = await Promise.all(candidates.filter(({ reply }) => !tracked.has(reply.providerMessageId)).map(({ reply, terms }) =>
    sourceFromReply(db, reply, terms, bandZone)));
  return checks.flatMap((source) => source ?? []);
}

export async function lockAgentOffer(db: Db, artistId: string, id: string, bandZone?: string | null) {
  const locked = await db.$queryRaw<{ id: string }[]>`SELECT id FROM "BookingAgentReply" WHERE id = ${id} AND "artistId" = ${artistId} FOR UPDATE`;
  if (!locked.length) return { source: null, tracked: false };
  const reply = await db.bookingAgentReply.findFirst({ where: { id, artistId }, include: agentInclude });
  if (!reply) return { source: null, tracked: false };
  const tracked = await db.bookingReply.findFirst({
    where: { ...campaignOfferWhere(artistId), providerMessageId: reply.providerMessageId }, select: { id: true }
  });
  if (tracked) return { source: null, tracked: true };
  const latest = await db.bookingAgentReply.findFirst({
    where: { artistId, threadId: reply.threadId }, orderBy: agentOrder, select: { id: true }
  });
  const terms = latest?.id === id ? candidateTerms(reply) : null;
  return { source: terms ? await sourceFromReply(db, reply, terms, bandZone) : null, tracked: false };
}
