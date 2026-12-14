import { isBookingOptedOut } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

type Db = Prisma.TransactionClient;

/**
 * This band's venues reachable through any address on its booking opt-out
 * list: the venue's own contacts, its primary contact, and the contacts on its
 * booking leads. Uses the same normalized match as the Approvals send check
 * (`isBookingOptedOut`): case-insensitive email, plus-aliases of that mailbox,
 * and the domain with its subdomains. Addresses never leave this function.
 */
export async function optedOutVenueIds(db: Db, artistId: string): Promise<Set<string>> {
  const optOuts = await db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } });
  if (!optOuts.length) return new Set();
  const hasEmail = { artistId, email: { not: null } };
  const [contacts, prospects] = await Promise.all([
    db.contact.findMany({
      where: { ...hasEmail, OR: [{ venue: { artistId } }, { primaryForVenues: { some: { artistId } } }] },
      select: { email: true, venueId: true, venue: { select: { artistId: true } }, primaryForVenues: { where: { artistId }, select: { id: true } } }
    }),
    db.bookingProspect.findMany({
      where: { artistId, venue: { artistId }, contact: hasEmail },
      select: { venueId: true, contact: { select: { email: true } } }
    })
  ]);
  const blocked = (email: string | null | undefined) => Boolean(email && isBookingOptedOut(email, optOuts));
  const ids = new Set<string>();
  for (const contact of contacts) {
    if (!blocked(contact.email)) continue;
    if (contact.venueId && contact.venue?.artistId === artistId) ids.add(contact.venueId);
    for (const venue of contact.primaryForVenues) ids.add(venue.id);
  }
  for (const prospect of prospects) if (prospect.venueId && blocked(prospect.contact?.email)) ids.add(prospect.venueId);
  return ids;
}
