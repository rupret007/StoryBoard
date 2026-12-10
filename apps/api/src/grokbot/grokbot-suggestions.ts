import { BOOKING_MAX_FOLLOW_UPS, GROKBOT_RESULT_REVIEW_ACTION, bandToday, grokBotSuggestions } from "@storyboard/shared";
import { opportunityDatesConflicts } from "../booking/opportunity-conflicts";
import { replyOfferedDates } from "../booking/booking-replies.service";
import { crmWebsite } from "../booking-agent/venue-discovery-sources";
import type { PrismaClient } from "../generated/prisma/client";
import { dateOnly } from "../operations/member-unavailability";
import { venueTimeZone } from "../venues/venue-contact-history";

const OPEN_HANDOFFS = ["awaiting_approval", "not_configured", "sent", "failed", "in_progress"] as const;
const ACTIVE_BOOKINGS = ["target", "outreach", "conversation", "offer", "hold"] as const;

export async function readGrokBotSuggestions(db: PrismaClient, artistId: string, now = new Date()) {
  const [venues, opportunities, silentPitches, handoffs, pendingReviews, zone] = await Promise.all([
    db.venue.findMany({
      where: { artistId, doNotContact: false }, orderBy: { id: "asc" }, take: 500,
      select: {
        id: true, name: true, notes: true, doNotContact: true,
        contacts: { where: { artistId }, select: { email: true, phone: true } },
        bookingProspects: { where: { artistId, websiteUrl: { not: null } }, take: 1, select: { id: true } }
      }
    }),
    db.bookingOpportunity.findMany({
      where: { artistId, stage: { in: [...ACTIVE_BOOKINGS] } }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 80,
      select: {
        id: true, title: true, stage: true, targetDate: true, proposedFeeMinor: true, paymentTerms: true, negotiationConditions: true,
        venue: { select: { id: true, artistId: true, name: true, city: true, doNotContact: true } },
        deals: { where: { artistId, status: { in: ["proposed", "negotiating", "accepted", "completed"] } }, select: { status: true } },
        bookingReplies: {
          where: { artistId, processingStatus: { not: "archived" } }, orderBy: [{ receivedAt: "desc" }, { id: "asc" }], take: 1,
          select: { proposedFeeMinor: true, materialConditions: true, proposedDate: true, proposedDates: true }
        }
      }
    }),
    db.bookingCampaignRecipient.findMany({
      where: {
        campaign: { artistId, status: { not: "closed" } }, prospect: { artistId, venue: { artistId, doNotContact: false } },
        status: "sent", replies: { none: { artistId } },
        OR: [{ followUpCount: { gte: BOOKING_MAX_FOLLOW_UPS } }, { followUpDueAt: { lte: now } }]
      },
      select: { followUpCount: true, opportunityId: true, prospect: { select: { venueId: true, opportunityId: true } } },
      orderBy: [{ lastFollowUpAt: "desc" }, { id: "asc" }], take: 300
    }),
    db.grokBotEscalation.findMany({
      where: { artistId, OR: [{ status: { in: [...OPEN_HANDOFFS] } }, { status: "answered", responseApprovalId: { not: null } }] },
      select: { venueId: true, opportunityId: true, status: true, responseApprovalId: true }
    }),
    db.approvalRequest.findMany({
      where: { artistId, actionType: GROKBOT_RESULT_REVIEW_ACTION, status: { in: ["pending", "proposed"] } }, select: { id: true }
    }),
    venueTimeZone(db, artistId)
  ]);
  const pending = new Set(pendingReviews.map(({ id }) => id));
  const open = handoffs.filter((row) => row.status !== "answered" || (row.responseApprovalId && pending.has(row.responseApprovalId)));
  const openVenues = new Set(open.map((row) => row.venueId));
  const openBookings = new Set(open.map((row) => row.opportunityId));
  const eligible = opportunities.filter(({ venue }) => !venue || (venue.artistId === artistId && !venue.doNotContact));
  const bookingByVenue = new Map<string, string>();
  for (const { id, venue } of eligible) {
    if (venue && !bookingByVenue.has(venue.id)) bookingByVenue.set(venue.id, id);
  }
  const eligibleIds = new Set(eligible.map(({ id }) => id));
  const dueVenues = new Set(silentPitches.map(({ prospect }) => prospect.venueId));
  const exhausted = new Map<string, string | null>();
  for (const pitch of silentPitches) {
    const venueId = pitch.prospect.venueId;
    if (!venueId || pitch.followUpCount < BOOKING_MAX_FOLLOW_UPS || exhausted.has(venueId)) continue;
    const bookingId = pitch.opportunityId ?? pitch.prospect.opportunityId;
    exhausted.set(venueId, bookingId && eligibleIds.has(bookingId) ? bookingId : null);
  }

  const today = bandToday(now, zone);
  const checks = eligible.flatMap((booking) => {
    if (openBookings.has(booking.id) || Boolean(booking.venue && openVenues.has(booking.venue.id))) return [];
    const reply = booking.bookingReplies[0];
    const dates = new Set([...(booking.targetDate ? [dateOnly(booking.targetDate)] : []), ...(reply ? replyOfferedDates(reply) : [])]);
    return [...dates].filter((date) => date >= today).map((date) => ({
      date, excludeOpportunityId: booking.id, city: booking.venue?.city ?? null
    }));
  }).slice(0, 80);
  const dateChecks = await opportunityDatesConflicts(db, artistId, checks, now);
  const conflicting = new Set(checks.flatMap((check, index) => dateChecks[index]?.length ? [check.excludeOpportunityId] : []));
  const offers = eligible.flatMap((row) => {
    const dateConflict = conflicting.has(row.id);
    const reply = row.bookingReplies[0];
    const accepted = row.deals.some(({ status }) => status === "accepted" || status === "completed");
    const hasTerms = !accepted && (
      row.proposedFeeMinor !== null || Boolean(row.paymentTerms?.trim() || row.negotiationConditions?.trim())
      || Boolean(reply && (reply.proposedFeeMinor !== null || reply.materialConditions?.trim()))
      || row.deals.some(({ status }) => status === "proposed" || status === "negotiating")
    );
    if (!dateConflict && !hasTerms && (row.stage !== "offer" || accepted)) return [];
    return [{
      id: row.id, title: row.title, venueName: row.venue?.name ?? null, doNotContact: false,
      openHandoff: openBookings.has(row.id) || Boolean(row.venue && openVenues.has(row.venue.id)), hasTerms, dateConflict
    }];
  }).sort((a, b) => Number(b.dateConflict) - Number(a.dateConflict) || Number(b.hasTerms) - Number(a.hasTerms));
  const offeredBookings = new Set(offers.filter((offer) => !offer.openHandoff).slice(0, 5).map(({ id }) => id));

  return grokBotSuggestions(venues.map((venue) => {
    const opportunityId = exhausted.get(venue.id) ?? bookingByVenue.get(venue.id) ?? null;
    return {
      id: venue.id, name: venue.name, doNotContact: venue.doNotContact,
      openHandoff: openVenues.has(venue.id) || Boolean(opportunityId && (openBookings.has(opportunityId) || offeredBookings.has(opportunityId))),
      hasEmail: venue.contacts.some((contact) => Boolean(contact.email?.trim())),
      hasPhone: venue.contacts.some((contact) => Boolean(contact.phone?.trim())),
      hasWebsite: Boolean(crmWebsite(venue.notes)) || venue.bookingProspects.length > 0,
      activeBooking: bookingByVenue.has(venue.id),
      opportunityId,
      unansweredPitch: dueVenues.has(venue.id),
      exhaustedFollowUps: exhausted.has(venue.id)
    };
  }), offers.filter((offer) => !offer.openHandoff).slice(0, 5));
}
