import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client";

// A first pitch may predate both the venue record and the booking pipeline.
export async function linkPitch(tx: Prisma.TransactionClient, artistId: string, campaignId: string, recipientId: string) {
  const pitch = await tx.bookingCampaignRecipient.findFirst({
    where: { id: recipientId, campaignId, campaign: { artistId }, prospect: { artistId } },
    include: { prospect: true }
  });
  if (!pitch) throw new NotFoundException("Pitch not found");
  if (!["drafted", "sent", "replied", "booked"].includes(pitch.status)) {
    throw new ConflictException("This pitch is no longer open. Refresh the campaign.");
  }
  const { prospect } = pitch;
  if (pitch.opportunityId && prospect.opportunityId && pitch.opportunityId !== prospect.opportunityId) {
    throw new ConflictException("Check the pitch and venue links before confirming this show.");
  }
  const id = pitch.opportunityId ?? prospect.opportunityId;
  const opportunity = id ? await tx.bookingOpportunity.findFirst({
    where: { id, artistId }, select: { venueId: true }
  }) : null;
  if (id && !opportunity) throw new NotFoundException("Booking opportunity not found");
  if (opportunity?.venueId && prospect.venueId && opportunity.venueId !== prospect.venueId) {
    throw new ConflictException("Check which venue is booked before confirming this show.");
  }
  const venueId = opportunity?.venueId ?? prospect.venueId;
  let venue;
  if (venueId) {
    venue = await tx.venue.findFirst({ where: { id: venueId, artistId }, select: { id: true, name: true } });
    if (!venue?.name.trim()) throw new BadRequestException("Check the linked venue before confirming the show.");
  } else {
    const { kind, name, city, region, country, capacity, notes } = prospect;
    if (kind !== "venue" || !name.trim() || !city.trim()) {
      throw new BadRequestException("Add the venue name and city to this pitch before confirming the show.");
    }
    // A second match makes the room ambiguous. Never guess from creation order.
    const matches = region?.trim() && country?.trim() ? await tx.$queryRaw<{ id: string; name: string }[]>`
      SELECT id, name FROM "Venue"
      WHERE "artistId" = ${artistId}
        AND lower(trim(name)) = lower(${name.trim()})
        AND lower(trim(city)) = lower(${city.trim()})
        AND lower(trim(region)) = lower(${region.trim()})
        AND lower(trim(country)) = lower(${country.trim()})
      LIMIT 2
    ` : [];
    const saved = matches.length === 1 ? matches[0] : undefined;
    venue = saved ?? await tx.venue.create({
      data: { artistId, name, city, region, country, capacity, notes }
    });
  }
  const opportunityId = id ?? (await tx.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: venue.name, stage: "conversation",
    sourceSystem: "booking_prospect", sourceRef: prospect.id
  } })).id;
  if (opportunity && !opportunity.venueId) {
    await tx.bookingOpportunity.update({ where: { id: opportunityId, artistId }, data: { venueId: venue.id } });
  }
  if (!prospect.venueId || !prospect.opportunityId) {
    await tx.bookingProspect.update({ where: { id: prospect.id, artistId }, data: { venueId: venue.id, opportunityId } });
  }
  if (pitch.opportunityId !== opportunityId) {
    await tx.bookingCampaignRecipient.update({ where: { id: pitch.id }, data: { opportunityId } });
  }
  return { opportunityId, venue, status: pitch.status };
}
