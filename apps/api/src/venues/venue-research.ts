import { venueFit, venueNextStep, type VenueResearch } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { crmWebsite } from "../booking-agent/venue-discovery-sources";

const limit = 200;
const rank = { strong: 0, possible: 1, weak: 2, unknown: 3 };

function latestPitches(db: Prisma.TransactionClient, artistId: string, venueIds: string[]) {
  return db.$queryRaw<Array<{ venueId: string; pitchedAt: Date; hasReply: boolean }>>`
    WITH pitches AS (
      SELECT p."venueId", COALESCE(delivery."sentAt", r."updatedAt") AS "pitchedAt", r.id,
        (r.status IN ('replied', 'declined', 'booked') OR EXISTS (
          SELECT 1 FROM "BookingReply" reply WHERE reply."artistId" = ${artistId} AND reply."recipientId" = r.id
        )) AS "hasReply"
      FROM "BookingProspect" p
      JOIN "BookingCampaignRecipient" r ON r."prospectId" = p.id
      JOIN "BookingCampaign" c ON c.id = r."campaignId" AND c."artistId" = ${artistId}
      LEFT JOIN LATERAL (
        SELECT MAX(d."sentAt") AS "sentAt" FROM "BookingCampaignDelivery" d
        WHERE d."artistId" = ${artistId} AND d."recipientId" = r.id AND d.status = 'sent'
      ) delivery ON TRUE
      WHERE p."artistId" = ${artistId} AND p."venueId" = ANY(${venueIds}::text[])
        AND (delivery."sentAt" IS NOT NULL OR r.status IN ('sent', 'replied', 'declined', 'booked'))
      UNION ALL
      SELECT COALESCE(p."venueId", a."venueKey"), a."updatedAt", a.id, EXISTS (
        SELECT 1 FROM "BookingAgentReply" reply WHERE reply."artistId" = ${artistId} AND reply."actionId" = a.id
      )
      FROM "BookingAgentAction" a
      LEFT JOIN "BookingProspect" p ON p.id = a."prospectId" AND p."artistId" = ${artistId}
      WHERE a."artistId" = ${artistId} AND a.kind = 'first_pitch' AND a.status = 'sent'
        AND COALESCE(p."venueId", a."venueKey") = ANY(${venueIds}::text[])
    )
    SELECT DISTINCT ON ("venueId") "venueId", "pitchedAt", "hasReply" FROM pitches
    ORDER BY "venueId", "pitchedAt" DESC, "hasReply" DESC, id
  `;
}

export async function venueResearch(db: Prisma.TransactionClient, artistId: string, now = new Date()) {
  const profile = await db.artistBookingProfile.findUnique({
    where: { artistId },
    select: { homeCity: true, homeRegion: true, homeCountry: true, targetCapacityMin: true, targetCapacityMax: true }
  });
  let ranked: VenueResearch[] = [];
  let afterId = "";

  // Scan in bounded batches so a high manual rating cannot hide a stronger fit.
  for (;;) {
    const venues = await db.venue.findMany({
      where: { artistId, id: { gt: afterId } },
      orderBy: { id: "asc" },
      take: limit,
      select: {
        id: true, name: true, city: true, region: true, country: true, capacity: true, fitScore: true,
        notes: true, driveMinutesFromBase: true,
        contacts: { where: { artistId, email: { not: null } }, take: 1, select: { id: true } },
        bookingProspects: { where: { artistId, websiteUrl: { not: null } }, take: 1, select: { id: true } },
        events: { where: { artistId, status: { not: "cancelled" }, startsAt: { lt: now } }, take: 1, select: { id: true } },
        opportunities: {
          where: { artistId, stage: { notIn: ["closed", "confirmed"] } },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 1, select: { stage: true }
        }
      }
    });
    if (!venues.length) break;
    const pitches = new Map((await latestPitches(db, artistId, venues.map(({ id }) => id)))
      .map((pitch) => [pitch.venueId, pitch]));
    for (const venue of venues) {
      const { id, name, city, region, capacity, fitScore } = venue;
      const pitch = pitches.get(id);
      const signals = {
        venueId: id,
        hasBookingEmail: venue.contacts.length > 0,
        hasWebsite: !!crmWebsite(venue.notes) || venue.bookingProspects.length > 0,
        playedBefore: venue.events.length > 0,
        activeStage: venue.opportunities[0]?.stage ?? null,
        lastPitchedAt: pitch?.pitchedAt ?? null,
        hasReply: pitch?.hasReply ?? false
      };
      const fit = venueFit(venue, profile, signals);
      ranked.push({ id, name, city, region, capacity, fitScore, ...fit, nextStep: venueNextStep(fit, signals) });
    }
    ranked.sort((a, b) => rank[a.level] - rank[b.level] ||
      (b.fitScore ?? -Infinity) - (a.fitScore ?? -Infinity) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    ranked = ranked.slice(0, limit);
    if (venues.length < limit) break;
    afterId = venues[venues.length - 1]!.id;
  }
  return ranked;
}
