import { bookingOptOutSchema, inferLikelyOpenDates } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import {
  crmVenues, crmWebsite, ImportedVenueDiscoverySource, normalize, venueNameKey,
  type DiscoverySearch, type DiscoveryVenue, type VenueDiscoverySource
} from "./venue-discovery-sources";

function publicUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

function identity(record: { name: string; city: string; website?: string | null | undefined; emails?: (string | null)[] }) {
  const url = publicUrl(record.website);
  const domain = url && new URL(url).hostname.replace(/^www\./, "");
  return [`name:${venueNameKey(record.name, record.city)}`,
    ...(domain && !/(^|\.)ticketmaster\.com$/.test(domain) ? [`domain:${domain}`] : []),
    ...(record.emails ?? []).flatMap((email) => email?.trim() ? [`email:${normalize(email)}`] : [])];
}

export async function collectDiscovery(tx: Prisma.TransactionClient, artistId: string,
  sources: VenueDiscoverySource[], today: string, timeZone: string) {
  const [profile, sprints, venues] = await Promise.all([
    tx.artistBookingProfile.findUnique({ where: { artistId } }),
    tx.bookingMarketSprint.findMany({ where: { artistId, status: "active" }, orderBy: { id: "asc" } }),
    crmVenues(tx, artistId)
  ]);
  const horizon = new Date(Date.parse(today) + 90 * 86_400_000).toISOString().slice(0, 10);
  const defaultMarket = { city: profile?.homeCity ?? "", region: profile?.homeRegion ?? null, country: profile?.homeCountry ?? null };
  const markets = sprints.length ? sprints : [{ ...defaultMarket, targetDateWindowStart: null, targetDateWindowEnd: null }];
  const allSources = [new ImportedVenueDiscoverySource(venues), ...sources];
  const results = await Promise.allSettled(markets.filter(({ city }) => city.trim()).flatMap((market) => {
    const start = market.targetDateWindowStart?.toISOString().slice(0, 10) ?? today;
    const end = market.targetDateWindowEnd?.toISOString().slice(0, 10) ?? horizon;
    const search: DiscoverySearch = {
      market: { city: market.city, region: market.region, country: market.country },
      genres: profile?.genres ?? [], capacityMin: profile?.targetCapacityMin ?? null,
      capacityMax: profile?.targetCapacityMax ?? null, dateWindow: { start, end }, today, timeZone };
    return allSources.map(async (source) => ({
      source: source.id, mode: source.mode, dateWindow: search.dateWindow,
      venues: (await source.search(search)).filter((venue) => fitsMarket(venue, search))
    }));
  }));
  return results;
}

function fitsMarket(venue: DiscoveryVenue, { market, capacityMin, capacityMax }: DiscoverySearch) {
  return Boolean(venue.name.trim()) && normalize(venue.city) === normalize(market.city) &&
    (!venue.region || !market.region || normalize(venue.region) === normalize(market.region)) &&
    (!venue.country || !market.country || normalize(venue.country) === normalize(market.country)) &&
    (venue.capacity == null || (venue.capacity >= (capacityMin ?? 0) && venue.capacity <= (capacityMax ?? Infinity)));
}

export async function saveDiscovery(tx: Prisma.TransactionClient, artistId: string,
  results: Awaited<ReturnType<typeof collectDiscovery>>, today: string, blackoutDates: string[]) {
  const [venues, prospects, contacts] = await Promise.all([
    crmVenues(tx, artistId),
    tx.bookingProspect.findMany({ where: { artistId, kind: "venue" }, orderBy: { id: "asc" } }),
    tx.contact.findMany({ where: { artistId, email: { not: null } }, select: { id: true, email: true } })
  ]);
  const contactEmails = new Map(contacts.map(({ id, email }) => [id, email]));
  const venueMatches = venues.map((venue) => ({ id: venue.id,
    keys: identity({ ...venue, website: crmWebsite(venue.notes), emails: venue.contacts.map(({ email }) => email) }) }));
  const prospectMatches = prospects.map((prospect) => {
    const metadata = metadataObject(prospect.sourceMetadata);
    return { row: prospect, keys: identity({ ...prospect, website: prospect.websiteUrl, emails: [
      contactEmails.get(prospect.contactId ?? "") ?? null,
      typeof metadata.publicBookingEmail === "string" ? metadata.publicBookingEmail : null
    ] }) };
  });
  const created = new Set<string>(), updated = new Set<string>();
  let failedSources = 0, ambiguous = 0;
  for (const result of results) {
    if (result.status === "rejected") { failedSources++; continue; }
    const { source, mode, dateWindow } = result.value;
    for (const venue of result.value.venues) {
      const website = publicUrl(venue.website);
      const sourceUrl = publicUrl(venue.sourceUrl) ?? website;
      const bookingEmail = bookingOptOutSchema.safeParse({ kind: "email", value: venue.publicBookingEmail });
      const email = bookingEmail.success ? bookingEmail.data.value : null;
      const keys = identity({ ...venue, website, emails: [email] });
      const related = venueMatches.filter((entry) => entry.id === venue.crmVenueId || keys.some((key) => entry.keys.includes(key)));
      const venueId = related[0]?.id;
      const matched = prospectMatches.filter(({ row, keys: existing }) =>
        (venueId && row.venueId === venueId) || (row.sourceSystem === source && row.sourceRef === venue.ref) ||
        keys.some((key) => existing.includes(key)));
      if (related.length > 1 || matched.length > 1) { ambiguous++; continue; }

      const prior = matched[0];
      const metadata = metadataObject(prior?.row.sourceMetadata);
      const evidence = { ...metadataObject(metadata.discoverySources), [source]: { mode, sourceUrl, recentShows: venue.recentShows, recentActs: venue.recentActs ?? [] } };
      const listed = Object.values(evidence).flatMap((item) => {
        const dates = metadataObject(item).recentShows;
        return Array.isArray(dates) ? dates.filter((date): date is string => typeof date === "string") : [];
      });
      const sourceMetadata = { ...metadata, discoverySources: evidence,
        source: metadata.source ?? source, sourceUrl: metadata.sourceUrl ?? sourceUrl,
        publicBookingEmail: metadata.publicBookingEmail ?? email,
        likelyOpenDates: inferLikelyOpenDates({ recentShows: listed, dateWindow, today, blackoutDates }) };
      if (prior) {
        const details = prior.row.status === "discovered" ? {
          ...(venueId && !prior.row.venueId ? { venueId } : {}), websiteUrl: prior.row.websiteUrl ?? website,
          capacity: prior.row.capacity ?? venue.capacity ?? null
        } : {};
        const data = { ...details, sourceMetadata };
        await tx.bookingProspect.update({ where: { id: prior.row.id, artistId }, data });
        Object.assign(prior.row, data);
        prior.keys.push(...keys);
        if (!created.has(prior.row.id)) updated.add(prior.row.id);
      } else {
        const row = await tx.bookingProspect.create({ data: { artistId, kind: "venue", status: "discovered",
          sourceSystem: source, sourceRef: venue.ref, name: venue.name, city: venue.city, region: venue.region ?? null,
          country: venue.country ?? null, capacity: venue.capacity ?? null, websiteUrl: website, venueId: venueId ?? null, sourceMetadata } });
        prospectMatches.push({ row, keys });
        created.add(row.id);
      }
    }
  }
  return { created: created.size, updated: updated.size, failedSources, ambiguous };
}

function metadataObject(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, Prisma.JsonValue> : {};
}
