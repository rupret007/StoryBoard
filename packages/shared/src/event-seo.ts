import { z } from "zod";
import { instantToOffsetIso } from "./zoned-date-time";

const CONTEXT = "https://schema.org";

type Band = { name: string; genres?: readonly string[] };
type Show = {
  title: string;
  type: string;
  status: string;
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
  timezone?: string | null;
  locationName?: string | null;
  address?: string | null;
  venue?: {
    name: string;
    addressLine?: string | null;
    city?: string | null;
    region?: string | null;
    country?: string | null;
  } | null;
};

export const musicEventDetailsSchema = z.object({
  organizerName: z.string().trim().max(200).optional(),
  organizerUrl: z.string().trim().max(500).optional(),
  ticketUrl: z.string().trim().max(500).optional(),
  price: z.string().trim().max(16).optional(),
  currency: z.string().trim().max(3).optional()
}).strict();

export type MusicEventDetails = z.infer<typeof musicEventDetailsSchema>;

const clean = (value?: string | null) => value?.trim() || undefined;

function musicGroup(band: Band) {
  const name = clean(band.name);
  if (!name) throw new Error("Record the band name before exporting.");
  const genre = [...new Set((band.genres ?? []).map(clean).filter((value) => value !== undefined))];
  return { "@type": "MusicGroup" as const, name, ...(genre.length ? { genre } : {}) };
}

export function buildMusicGroup(band: Band) {
  return { "@context": CONTEXT, ...musicGroup(band) };
}

export function buildMusicEvent(show: Show, band: Band) {
  if (show.type !== "gig" || !["confirmed", "completed", "cancelled"].includes(show.status)) {
    throw new Error("The show needs a confirmed booking before you can export it.");
  }
  const name = clean(show.title);
  if (!name) throw new Error("Record the public show name before exporting.");
  const timezone = clean(show.timezone);
  const startDate = show.startsAt && timezone ? instantToOffsetIso(show.startsAt, timezone) : null;
  if (!startDate) throw new Error("Record the show's start time and venue timezone before exporting.");
  const endDate = show.endsAt && timezone && +new Date(show.endsAt) > +new Date(startDate)
    ? instantToOffsetIso(show.endsAt, timezone)
    : null;

  const placeName = clean(show.locationName) ?? clean(show.venue?.name);
  const venue = placeName?.toLowerCase() === clean(show.venue?.name)?.toLowerCase() ? show.venue : null;
  const streetAddress = clean(show.address) ?? clean(venue?.addressLine);
  if (!placeName || !streetAddress) throw new Error("Record the venue name and full street address before exporting.");
  // A show-specific address may be in a different city. Keep it intact.
  const venueAddress = !clean(show.address) || clean(show.address) === clean(venue?.addressLine) ? venue : null;
  const addressLocality = clean(venueAddress?.city);
  const addressRegion = clean(venueAddress?.region);
  const addressCountry = clean(venueAddress?.country);

  return {
    "@context": CONTEXT,
    "@type": "MusicEvent" as const,
    name,
    startDate,
    ...(endDate ? { endDate } : {}),
    eventStatus: `${CONTEXT}/${show.status === "cancelled" ? "EventCancelled" : "EventScheduled"}`,
    eventAttendanceMode: `${CONTEXT}/OfflineEventAttendanceMode`,
    performer: musicGroup(band),
    location: {
      "@type": "Place" as const,
      name: placeName,
      address: {
        "@type": "PostalAddress" as const,
        streetAddress,
        ...(addressLocality ? { addressLocality } : {}),
        ...(addressRegion ? { addressRegion } : {}),
        ...(addressCountry ? { addressCountry } : {})
      }
    }
  };
}

export type MusicEventJsonLd = ReturnType<typeof buildMusicEvent>;
export type MusicGroupJsonLd = ReturnType<typeof buildMusicGroup>;

function publicUrl(value: string | undefined, label: string) {
  const text = clean(value);
  if (!text) return undefined;
  try {
    const url = new URL(text);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    // Use the same response for invalid and non-public URL forms.
  }
  throw new Error(`Enter a valid web link for ${label}.`);
}

export function enrichMusicEvent(event: MusicEventJsonLd, details: MusicEventDetails) {
  const organizerName = clean(details.organizerName);
  const organizerUrl = publicUrl(details.organizerUrl, "the organizer");
  if (organizerUrl && !organizerName) throw new Error("Enter the organizer's name.");
  const ticketUrl = publicUrl(details.ticketUrl, "tickets");
  const priceText = clean(details.price);
  const currency = clean(details.currency)?.toUpperCase();
  const price = priceText === undefined ? undefined : Number(priceText);
  if (priceText !== undefined || currency !== undefined) {
    if (price === undefined || !/^\d+(?:\.\d{1,2})?$/.test(priceText ?? "") || !Number.isFinite(price) || !/^[A-Z]{3}$/.test(currency ?? "")) {
      throw new Error("Enter the public admission price and its three-letter currency code together.");
    }
  }
  return {
    ...event,
    ...(organizerName ? { organizer: { "@type": "Organization", name: organizerName, ...(organizerUrl ? { url: organizerUrl } : {}) } } : {}),
    ...(ticketUrl || price !== undefined ? {
      offers: {
        "@type": "Offer",
        ...(ticketUrl ? { url: ticketUrl } : {}),
        ...(price !== undefined ? { price, priceCurrency: currency } : {})
      }
    } : {})
  };
}

export function formatJsonLd(value: MusicEventJsonLd | MusicGroupJsonLd) {
  // Script tags in public text must not terminate the enclosing JSON-LD tag.
  return JSON.stringify(value, null, 2).replace(/</g, "\\u003c");
}
