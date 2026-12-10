import {
  GROKBOT_MAX_TARGET_DATES, GROKBOT_REVIEW_ONLY, bandToday, blockingHoldConflicts, bookingCopyLintViolations,
  buildGrokBotBriefing, defaultPreferredShowDays, grokBotPlan, grokBotResultHasContactDetails,
  type GrokBotBriefing, type GrokBotHandoffKind, type GrokBotHandoffPacket
} from "@storyboard/shared";
import type { BandRulesService } from "../booking/band-rules.service";
import { bandOpenDates } from "../booking/open-dates";
import { opportunityDatesConflicts } from "../booking/opportunity-conflicts";
import { readEpk } from "../epk/epk.service";
import type { PrismaClient } from "../generated/prisma/client";
import { dateOnly } from "../operations/member-unavailability";
import { venueContactHistory, venueTimeZone } from "../venues/venue-contact-history";

type Request = {
  artistId: string;
  bandName: string;
  kind: GrokBotHandoffKind;
  summary: string;
  venueId: string | null;
  opportunityId: string | null;
  targetDates: string[];
  ask?: string | undefined;
  fallback?: string | undefined;
};

function safeText(value: string | null | undefined) {
  const text = value?.trim();
  return text && !grokBotResultHasContactDetails(text) && !bookingCopyLintViolations(text).length ? text : null;
}
function requiredText(value: string, fallback: string) {
  return safeText(value) ?? fallback;
}

export async function buildBandGrokBotBriefing(db: PrismaClient, rules: BandRulesService, request: Request, now = new Date()): Promise<GrokBotBriefing> {
  const { artistId, bandName, kind, venueId, opportunityId } = request;
  const [rulesView, venue, booking, history, timezone, epk, profile] = await Promise.all([
    rules.get(artistId),
    venueId ? db.venue.findFirst({
      where: { id: venueId, artistId },
      select: {
        id: true, name: true, city: true, region: true, capacity: true, relationshipTier: true, primaryContactId: true,
        contacts: {
          where: { artistId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, fullName: true, role: true, email: true, phone: true }
        },
        _count: { select: { events: { where: { artistId, type: "gig", status: { in: ["confirmed", "completed"] }, startsAt: { lt: now } } } } }
      }
    }) : null,
    opportunityId ? db.bookingOpportunity.findFirst({
      where: { id: opportunityId, artistId }, select: { title: true, stage: true, targetDate: true }
    }) : null,
    venueId ? venueContactHistory(db, artistId, [venueId]) : new Map<string, Date>(),
    venueTimeZone(db, artistId),
    readEpk(db, artistId),
    db.artistBookingProfile.findUnique({ where: { artistId }, select: { preferredShowDays: true } })
  ]);
  const lastContact = venue ? history.get(venue.id) : null;
  const lastContactedOn = lastContact ? bandToday(lastContact, timezone) : null;
  const targetDate = booking?.targetDate ? dateOnly(booking.targetDate) : null;
  const requested = request.targetDates.length ? request.targetDates : targetDate ? [targetDate] : [];
  const today = bandToday(now, timezone);
  const upcoming = requested.filter((date) => date >= today);
  const checks = upcoming.map((date) => ({ date, ...(opportunityId ? { excludeOpportunityId: opportunityId } : {}), city: venue?.city ?? null }));
  const conflicts = await opportunityDatesConflicts(db, artistId, checks, now);
  const available = upcoming.filter((_, index) => blockingHoldConflicts(conflicts[index] ?? []).length === 0);
  const preferred = rulesView.rules.preferredNights.length ? rulesView.rules.preferredNights : profile?.preferredShowDays ?? defaultPreferredShowDays;
  const availableDates = available.length || request.targetDates.length ? available : await bandOpenDates(db, artistId, {
    now, timezone, weekdays: preferred, limit: GROKBOT_MAX_TARGET_DATES
  });
  const contacts = venue?.contacts ?? [];
  const contact = contacts.find((item) => item.id === venue?.primaryContactId)
    ?? contacts.find((item) => /\b(?:booking|booker|talent buyer|promoter)\b/i.test(item.role ?? ""))
    ?? contacts.find((item) => item.email?.trim() || item.phone?.trim()) ?? contacts[0];
  const { feeFloorMinor, currency, playbook } = rulesView.rules;
  const feeFloor = feeFloorMinor !== null && /^[A-Z]{3}$/.test(currency) ? { amountMinor: feeFloorMinor, currency } : null;
  const planInput = {
    kind, bandName, feeFloor: rulesView.facts.find((value) => value.startsWith("Fee floor: "))?.slice("Fee floor: ".length) ?? null,
    ask: safeText(request.ask), fallback: safeText(request.fallback)
  };
  const plan = grokBotPlan({ ...planInput, dates: requested });
  const reviewPlan = grokBotPlan({ ...planInput, dates: availableDates });
  const legacy = buildGrokBotBriefing({
    kind, plan, bandName, summary: request.summary,
    venue: venue ? { name: venue.name, city: venue.city, tier: venue.relationshipTier, lastContactedOn, showsPlayed: venue._count.events } : null,
    booking: booking ? { title: booking.title, stage: booking.stage, targetDate } : null,
    bandFacts: rulesView.facts
  });

  const talkingPoints = rulesView.approved ? playbook.filter(({ topic, answer }) => safeText(topic) && safeText(answer)) : [];
  const packet: GrokBotHandoffPacket = {
    version: 2, mode: "review_only",
    venue: venue ? {
      name: requiredText(venue.name, "Venue"), city: safeText(venue.city), region: safeText(venue.region),
      capacity: venue.capacity, relationship: venue.relationshipTier, lastContactedOn, showsPlayed: venue._count.events
    } : null,
    contact: contact ? {
      name: safeText(contact.fullName), role: safeText(contact.role), hasEmail: Boolean(contact.email?.trim()), hasPhone: Boolean(contact.phone?.trim())
    } : null,
    booking: booking ? { title: requiredText(booking.title, "Booking"), stage: booking.stage, targetDate } : null,
    epk: {
      bandName: requiredText(epk.bandName, "Band"), homeMarket: safeText(epk.homeMarket), bookingPitch: safeText(epk.bookingPitch),
      genres: epk.genres.filter((genre) => safeText(genre)), capacityRange: epk.capacityRange,
      pressKitUrl: epk.links.pressKitUrl, liveVideoUrl: epk.links.liveVideoUrl
    },
    timezone, availableDates, feeFloor, talkingPoints, doNotSay: [...GROKBOT_REVIEW_ONLY],
    ask: reviewPlan?.ask ?? safeText(request.ask) ?? "Check the recorded facts and send options back for the band to review."
  };
  return { ...legacy, packet };
}
