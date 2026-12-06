import { BadRequestException } from "@nestjs/common";
import { isBookingOptedOut, venueContactAddPayloadSchema, type VenueContactAddPayload } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

type Tx = Pick<Prisma.TransactionClient, "contact" | "bookingProspect" | "bookingOptOut" | "venue">;

export function parseVenueContactAdd(payload: unknown): VenueContactAddPayload {
  const parsed = venueContactAddPayloadSchema.safeParse(payload);
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/**
 * Runs an approved "add this contact": reuse this band's contact with that
 * address or create it, then point the prospect's pitches at it. An address on
 * the do-not-contact list is refused. Writes only this band's records; sends nothing.
 */
export async function applyVenueContactAdd(tx: Tx, artistId: string, payload: VenueContactAddPayload) {
  const optOuts = await tx.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } });
  if (isBookingOptedOut(payload.email, optOuts)) throw new BadRequestException("That address is on the do-not-contact list. Nothing was added.");
  const prospect = payload.prospectId
    ? await tx.bookingProspect.findFirst({ where: { id: payload.prospectId, artistId }, select: { id: true, venueId: true } })
    : null;
  if (payload.prospectId && !prospect) throw new BadRequestException("That prospect is gone. Nothing was added.");
  const wantedVenueId = payload.venueId ?? prospect?.venueId ?? null;
  // Only link a venue this band owns; otherwise keep the contact unlinked.
  const venueId = wantedVenueId
    ? (await tx.venue.findFirst({ where: { id: wantedVenueId, artistId }, select: { id: true } }))?.id ?? null
    : null;
  const existing = await tx.contact.findFirst({ where: { artistId, email: { equals: payload.email, mode: "insensitive" } }, select: { id: true } });
  const contact = existing ?? await tx.contact.create({
    data: {
      artistId, venueId, fullName: payload.fullName ?? payload.email, email: payload.email, role: "Booking",
      notes: "Added after a venue reply said this address handles booking."
    },
    select: { id: true }
  });
  const prospectUpdated = prospect
    ? (await tx.bookingProspect.updateMany({ where: { id: prospect.id, artistId }, data: { contactId: contact.id } })).count === 1
    : false;
  return { contactId: contact.id, created: !existing, prospectUpdated };
}
