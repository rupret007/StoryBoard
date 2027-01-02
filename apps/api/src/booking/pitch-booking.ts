import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { sameCountry, sameRegion } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

type Place = { region: string | null; country: string | null };

const isFull = ({ region, country }: Place) => Boolean(region?.trim() && country?.trim());

// Venues asks only for a name and city, so a blank state or country is unknown, not different.
const conflicts = (a: Place, b: Place) =>
  Boolean(a.region?.trim() && b.region?.trim() && !sameRegion(a.region, b.region)) ||
  Boolean(a.country?.trim() && b.country?.trim() && !sameCountry(a.country, b.country));

/** Prefer an unambiguous saved room. Pitch linking always requires a single match. */
export async function savedVenue(
  tx: Prisma.TransactionClient,
  artistId: string,
  pitch: Place & { name: string; city: string },
  source: "pitch" | "conversion" = "pitch"
) {
  const named = await tx.$queryRaw<(Place & { id: string; name: string })[]>`
    SELECT id, name, region, country FROM "Venue"
    WHERE "artistId" = ${artistId}
      AND lower(trim(name)) = lower(${pitch.name.trim()})
      AND lower(trim(city)) = lower(${pitch.city.trim()})
  `;
  if (!named.length) return undefined;
  // Earlier pitches linked to a room can tell its state when the room itself does not.
  const linked = await tx.bookingProspect.findMany({
    where: { artistId, venueId: { in: named.map(({ id }) => id) } },
    select: { venueId: true, region: true, country: true }
  });
  const possible = named.filter((venue) =>
    ![venue, ...linked.filter(({ venueId }) => venueId === venue.id)].some((place) => conflicts(place, pitch)));
  const full = isFull(pitch) ? possible.filter(isFull) : [];
  const matches = full.length ? full : possible;
  if (matches.length === 1) return matches[0];
  if (source !== "conversion" || matches.length < 2 || matches.length !== named.length) return undefined;

  // A manager may have saved the same blank name-and-city card twice. Only
  // interchangeable placeholders can share a stable representative. Never
  // guess between rooms with their own location, contacts or booking history.
  const empty = await tx.venue.findMany({
    where: {
      artistId, id: { in: matches.map(({ id }) => id) },
      region: null, country: null, addressLine: null, lat: null, lng: null,
      driveMinutesFromBase: null, fitScore: null, capacity: null, notes: null,
      genres: { isEmpty: true }, programmingMonths: { isEmpty: true }, seasonNotes: null,
      nextContactAt: null, nextContactNote: null, doNotContact: false,
      doNotContactAt: null, doNotContactReason: null, relationshipTier: null,
      primaryContactId: null, organizationId: null,
      contacts: { none: {} }, touches: { none: {} }, networkLinks: { none: {} },
      opportunities: { none: {} }, bookingProspects: { none: {} }, events: { none: {} }
    },
    orderBy: { id: "asc" },
    select: { id: true, name: true, city: true }
  });
  const [first] = empty;
  if (!first || empty.length !== matches.length || !empty.every((room) =>
    room.name === first.name && room.city === first.city)) return undefined;
  return first;
}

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
    const saved = await savedVenue(tx, artistId, { name, city, region, country });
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
