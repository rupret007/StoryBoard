import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { PitchShow } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

export function bookedPitchCount(artistId: string) {
  return { select: { campaignRecipients: { where: { status: "booked", campaign: { artistId } } } } } as const;
}

// Campaigns can share a prospect and may have copied its opportunity when adding the recipient.
// Once one pitch has booked it, that show no longer supplies details for another open pitch.
export function bookingForPitch<T extends { id: string; _count: { campaignRecipients: number } }>(
  pitch: { status: string; prospect: { opportunityId: string | null } }, candidate: T | null
) {
  if (candidate && pitch.status !== "booked" && candidate.id === pitch.prospect.opportunityId &&
      candidate._count.campaignRecipients > 0) return null;
  return candidate;
}

/** Resolve the pitch inside the booking transaction. A prospect may not have reached the pipeline yet. */
export async function linkPitchForBooking(
  tx: Prisma.TransactionClient, artistId: string, campaignId: string, recipientId: string, show: PitchShow
) {
  const pitch = await tx.bookingCampaignRecipient.findFirst({
    where: { id: recipientId, campaignId, campaign: { artistId }, prospect: { artistId } },
    include: { prospect: true }
  });
  if (!pitch) throw new NotFoundException("Campaign recipient not found");
  if (!["sent", "replied", "drafted", "booked"].includes(pitch.status)) {
    throw new ConflictException("This pitch is no longer open for booking. Refresh the campaign.");
  }

  const { prospect } = pitch;
  const linkedId = pitch.opportunityId ?? prospect.opportunityId;
  const candidate = linkedId ? await tx.bookingOpportunity.findFirst({
    where: { artistId, id: linkedId },
    include: { _count: bookedPitchCount(artistId), event: { where: { artistId }, select: { id: true, venueId: true, status: true, startsAt: true, timezone: true } } }
  }) : null;
  if (linkedId && !candidate) throw new NotFoundException("Booking opportunity not found");
  const linked = bookingForPitch(pitch, candidate);
  if (linked?.stage === "closed") throw new ConflictException("This booking is closed.");
  if (linked?.event?.status === "confirmed") {
    return { pitch, opportunityId: linked.id, confirmed: linked.event };
  }

  const venueId = linked?.venueId ?? prospect.venueId ?? linked?.event?.venueId;
  if ([linked?.venueId, prospect.venueId, linked?.event?.venueId].some(id => id && id !== venueId)) {
    throw new ConflictException("The pitch and booking have different venues. Check the booking before confirming.");
  }
  let venue = venueId ? await tx.venue.findFirst({ where: { id: venueId, artistId } }) : null;
  if (venueId && !venue) throw new NotFoundException("Venue not found");
  if (venue && show.venueName && venue.name !== show.venueName) {
    throw new ConflictException("The venue changed. Refresh the campaign before confirming.");
  }
  if (!venue) {
    const name = show.venueName ?? (prospect.kind === "venue" ? prospect.name.trim() : "");
    const city = show.city ?? prospect.city.trim();
    if (!name || !city) throw new BadRequestException("Enter the venue name and city.");
    venue = await tx.venue.create({ data: {
      artistId, name, city, region: prospect.region, country: prospect.country
    } });
  }

  const opportunity = linked ?? await tx.bookingOpportunity.create({ data: {
    artistId, title: show.title, stage: "outreach", venueId: venue.id,
    sourceSystem: "booking_campaign_recipient", sourceRef: recipientId
  } });
  if (!opportunity.venueId) {
    await tx.bookingOpportunity.update({ where: { artistId, id: opportunity.id }, data: { venueId: venue.id } });
  }
  if (!prospect.opportunityId || prospect.opportunityId === opportunity.id) {
    await tx.bookingProspect.update({
      where: { artistId, id: prospect.id }, data: { venueId: venue.id, opportunityId: opportunity.id }
    });
  }
  await tx.bookingCampaignRecipient.update({
    where: { id: recipientId, campaignId }, data: { opportunityId: opportunity.id }
  });
  // A reply may predate the opportunity. Include its venue hold evidence in the normal confirmation check.
  await tx.bookingReply.updateMany({
    where: { artistId, recipientId, opportunityId: null }, data: { opportunityId: opportunity.id }
  });
  return { pitch, opportunityId: opportunity.id, confirmed: null };
}
