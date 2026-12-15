import type { Prisma } from "../generated/prisma/client";
import type { TicketmasterAdapter } from "../integrations/adapters/adapter.types";
import { localDay } from "./first-pitch-history";

export const VENUE_DISCOVERY_SOURCES = Symbol("VENUE_DISCOVERY_SOURCES");
export type DiscoverySearch = {
  market: { city: string; region: string | null; country: string | null };
  genres: readonly string[];
  capacityMin: number | null;
  capacityMax: number | null;
  dateWindow: { start: string; end: string };
  today: string;
  timeZone: string;
};
export type DiscoveryVenue = {
  ref: string;
  name: string;
  city: string;
  region?: string | null;
  country?: string | null;
  capacity?: number | null;
  website?: string | null;
  publicBookingEmail?: string | null;
  sourceUrl?: string | null;
  crmVenueId?: string;
  recentShows: string[];
  /** Event titles at this room. Act names are split later; empty when the source has none. */
  recentActs?: string[];
};
export interface VenueDiscoverySource {
  readonly id: string;
  readonly mode: "mock" | "real";
  search(input: DiscoverySearch): Promise<DiscoveryVenue[]>;
}

export const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
export const venueNameKey = (name: string, city: string) => JSON.stringify([normalize(name), normalize(city)]);

export class TicketmasterVenueDiscoverySource implements VenueDiscoverySource {
  readonly id = "ticketmaster";
  get mode() { return this.adapter.mode; }
  constructor(private readonly adapter: TicketmasterAdapter) {}

  async search({ market, timeZone }: DiscoverySearch) {
    const { venues, events } = await this.adapter.searchMarket({
      city: market.city, ...(market.region ? { region: market.region } : {}),
      ...(market.country ? { country: market.country } : {})
    });
    return venues.map((venue): DiscoveryVenue => {
      const matched = events.filter((event) => event.city &&
        venueNameKey(event.venueName, event.city) === venueNameKey(venue.name, venue.city || market.city) &&
        (!event.state || !venue.state || normalize(event.state) === normalize(venue.state)));
      return {
        ref: `venue:${venue.id}`, name: venue.name, city: venue.city || market.city,
        region: venue.state ?? market.region, country: venue.country ?? market.country,
        capacity: venue.capacity ?? null, sourceUrl: venue.url ?? null,
        recentShows: matched.map((event) => new Date(event.startAt)).filter((date) => Number.isFinite(date.getTime()))
          .map((date) => localDay(date, timeZone)),
        recentActs: matched.flatMap((event) => {
          const name = event.name?.trim();
          return name ? [name.slice(0, 200)] : [];
        })
      };
    });
  }
}

export class MockVenueDiscoverySource implements VenueDiscoverySource {
  readonly id = "mock_venue_discovery";
  readonly mode = "mock";
  async search({ market, today }: DiscoverySearch) {
    return [{ ref: venueNameKey("Example Hall", market.city), name: "Example Hall", ...market,
      website: "https://example.com", sourceUrl: "https://example.com/shows", publicBookingEmail: "booking@example.com",
      recentShows: [7, 14].map((days) => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10)),
      recentActs: ["Bad Genes", "Low Fi"] }];
  }
}

export function crmVenues(tx: Prisma.TransactionClient, artistId: string) {
  return tx.venue.findMany({ where: { artistId }, select: {
    id: true, name: true, city: true, region: true, country: true, capacity: true, notes: true,
    contacts: { where: { artistId }, select: { email: true } }
  } });
}

export const crmWebsite = (notes: string | null) => /^Website: ([^\r\n]+)/im.exec(notes ?? "")?.[1]?.trim();

export class ImportedVenueDiscoverySource implements VenueDiscoverySource {
  readonly id = "imported_venues";
  readonly mode = "real";
  constructor(private readonly venues: Awaited<ReturnType<typeof crmVenues>>) {}

  async search({ market }: DiscoverySearch) {
    return this.venues.filter((venue) => normalize(venue.city) === normalize(market.city)).map((venue): DiscoveryVenue => {
      const website = crmWebsite(venue.notes);
      const publicBookingEmail = venue.contacts.find(({ email }) =>
        /^(booking|bookings|booking[-_.]inquiries)@/i.test(email?.trim() ?? ""))?.email ?? null;
      return { ref: venue.id, crmVenueId: venue.id, name: venue.name, city: venue.city, region: venue.region,
        country: venue.country, capacity: venue.capacity, ...(website ? { website, sourceUrl: website } : {}),
        publicBookingEmail, recentShows: [] };
    });
  }
}
