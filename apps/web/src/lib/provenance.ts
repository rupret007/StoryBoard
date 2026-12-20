import { gmailThreadUrl, resolveRecordProvenance, type RecordProvenance } from "@storyboard/shared";
import type { BookingOpportunity, BookingReply, Venue } from "./types";

/** Channel a reply came in on: hand-logged replies record it in evidence; tracked ones are email. */
export function replyChannel(reply: Pick<BookingReply, "evidence" | "analysisMode">): string {
  const evidence = reply.evidence;
  if (evidence && !Array.isArray(evidence) && typeof evidence === "object" && typeof evidence.channel === "string") return evidence.channel;
  return "email";
}

/** Booking Inbox reply card: where the reply came from and the thread to open, or why there is none. */
export function replyProvenance(reply: BookingReply, artistSlug: string | null | undefined): RecordProvenance {
  const channel = replyChannel(reply);
  const prospect = reply.recipient?.prospect;
  return resolveRecordProvenance({
    channel,
    externalUrl: channel === "email" ? gmailThreadUrl(reply.providerThreadId) : null,
    website: prospect?.websiteUrl ?? null,
    recipientId: reply.recipientId ?? reply.recipient?.id ?? null,
    notes: prospect?.notes ?? null,
    email: reply.fromEmail,
    text: reply.snippet ?? null,
    artistSlug,
    noun: "reply"
  });
}

/** Pipeline card: the venue behind the booking and whether it is seeded sample data. */
export function opportunityProvenance(opportunity: BookingOpportunity, artistSlug: string | null | undefined): RecordProvenance {
  const venue = opportunity.venue ?? null;
  return resolveRecordProvenance({
    channel: "manual",
    notes: [venue?.notes, opportunity.marketNotes].filter(Boolean).join("\n") || null,
    internalHref: venue ? `/venues?venue=${encodeURIComponent(venue.id)}` : null,
    internalLabel: venue ? "Open venue" : null,
    artistSlug,
    noun: "booking"
  });
}

/** Venue row or pack: sample label plus the venue's apply page when one is saved. */
export function venueProvenance(venue: Pick<Venue, "notes"> & { email?: string | null }, artistSlug: string | null | undefined, website?: string | null): RecordProvenance {
  return resolveRecordProvenance({
    channel: website ? "website" : "manual",
    website: website ?? null,
    notes: venue.notes ?? null,
    email: venue.email ?? null,
    artistSlug,
    noun: "venue"
  });
}

const SOCIAL_CHANNEL: Record<string, string> = { instagram: "instagram_post", facebook: "facebook_post", youtube: "youtube", tiktok: "tiktok" };

/** Public link for a published post when the platform id alone is enough to build one. */
export function socialPostUrl(platform: string, externalPostId: string | null | undefined): string | null {
  const id = externalPostId?.trim() ?? "";
  if (platform === "youtube" && /^[A-Za-z0-9_-]{11}$/.test(id)) return `https://www.youtube.com/watch?v=${id}`;
  if (platform === "facebook" && /^\d+(_\d+)?$/.test(id)) return `https://www.facebook.com/${id}`;
  return null;
}

/** Recent-sends row: simulated sends are sample data; real sends link to the post when possible. */
export function socialSendProvenance(log: { platform: string; externalPostId: string | null; adapterMode: string }): RecordProvenance {
  const simulated = log.adapterMode !== "real";
  return resolveRecordProvenance({
    channel: SOCIAL_CHANNEL[log.platform] ?? "social",
    permalink: simulated ? null : socialPostUrl(log.platform, log.externalPostId),
    isDemo: simulated,
    sampleNote: simulated ? "Simulated send (nothing was posted)" : null,
    noun: "post"
  });
}
