/**
 * Provenance and sample-data labels for records the band sees on a card.
 *
 * Every lead, reply, deal, venue or post card answers two questions in plain
 * English: "Is this real?" and "Where did it come from, and can I open it?".
 * Seeded demo data inside a real band (a fictional venue, a demo reply id, an
 * `.example.test` address) must say so, and a card with no saved link must say
 * why instead of leaving the person guessing.
 *
 * Pure and deterministic: no network, no clock, no randomness.
 */

/** The Demo Band workspace slug. Same value as `DEMO_BAND_SLUG` in `social/adapter-mode`. */
const DEMO_WORKSPACE_SLUG = "demo-band";

export const SAMPLE_BADGE_LABEL = "Sample data";

export type SampleRecordInput = {
  artistSlug?: string | null | undefined;
  artistId?: string | null | undefined;
  recipientId?: string | null | undefined;
  email?: string | null | undefined;
  text?: string | null | undefined;
  notes?: string | null | undefined;
  sourceUrl?: string | null | undefined;
  externalUrl?: string | null | undefined;
  permalink?: string | null | undefined;
  website?: string | null | undefined;
  isDemo?: boolean | null | undefined;
  isSample?: boolean | null | undefined;
  /** Plain-English reason shown when `isDemo` / `isSample` is the marker, e.g. "Simulated send (nothing was posted)". */
  sampleNote?: string | null | undefined;
};

export type ProvenanceInput = SampleRecordInput & {
  /** Where it came from: instagram, facebook, email, gmail, phone, text, in_person, website, metricool, social, manual, other. */
  channel?: string | null | undefined;
  /** A safe in-app path such as `/booking?tab=replies#reply-123`. */
  internalHref?: string | null | undefined;
  /** Label for the in-app link. Defaults to "Open source". */
  internalLabel?: string | null | undefined;
  /** What the record is, for honest copy ("reply", "venue", "post"). Defaults to "record". */
  noun?: string | null | undefined;
};

export type RecordProvenance = {
  isSample: boolean;
  sampleBadgeLabel: string | null;
  sampleReason: string | null;
  sourceLabel: string;
  actionHref: string | null;
  actionLabel: string | null;
  isExternal: boolean;
  noLinkExplanation: string | null;
};

const EXAMPLE_ADDRESS = /\.example\.test\b|@example\.com\b/i;
const FICTIONAL_NOTE = /fictional demo venue/i;
const SAMPLE_NOTE = /\bsample data\b/i;
/** RFC 2606 / 6761 reserved names never resolve to a real page, so they are never offered as a link. */
const RESERVED_HOST = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/i;

function text(value: string | null | undefined) {
  return typeof value === "string" ? value : "";
}

/** Why a record is sample data, or null when nothing marks it as sample. */
export function sampleRecordReason(input: SampleRecordInput): string | null {
  const notes = text(input.notes);
  if (FICTIONAL_NOTE.test(notes)) return "Fictional demo venue (not a real offer)";
  if (SAMPLE_NOTE.test(notes) || SAMPLE_NOTE.test(text(input.text))) return "Marked as sample data";
  if (text(input.recipientId).trim().toLowerCase().startsWith("demo-")) return "Seeded demo reply (not a real message)";
  const scanned = [input.email, input.text, input.notes, input.sourceUrl, input.externalUrl, input.permalink, input.website].map(text);
  if (scanned.some((value) => EXAMPLE_ADDRESS.test(value))) return "Placeholder example address (not a real contact)";
  const slug = text(input.artistSlug).trim().toLowerCase();
  const artistId = text(input.artistId).trim().toLowerCase();
  if (slug === DEMO_WORKSPACE_SLUG || artistId.startsWith(DEMO_WORKSPACE_SLUG)) return "Demo workspace example";
  if (input.isDemo === true || input.isSample === true) return text(input.sampleNote).trim() || "Marked as sample data";
  return null;
}

/** True for Demo Band records and for seeded fictional records inside a real band. */
export function isSampleRecord(input: SampleRecordInput): boolean {
  return sampleRecordReason(input) !== null;
}

/** An `http(s)` URL with a real host, normalized; anything else (javascript:, data:, relative, reserved test hosts) is null. */
export function safeExternalUrl(value: string | null | undefined): string | null {
  const raw = text(value).trim();
  if (!raw || raw.length > 2048 || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname || !url.hostname.includes(".") || RESERVED_HOST.test(url.hostname)) return null;
  if (url.username || url.password) return null;
  return url.toString();
}

/** A same-app path ("/booking?tab=replies#reply-1"). Protocol-relative, backslash and scheme paths are null. */
export function safeInternalHref(value: string | null | undefined): string | null {
  const raw = text(value).trim();
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /\s/.test(raw) || raw.length > 512) return null;
  if (/^\/[^/?#]*:/.test(raw)) return null;
  return raw;
}

/**
 * Gmail web link for a tracked thread. Gmail thread ids are hex; hand-logged
 * (`logged:`), mock and demo thread ids are not, so they get no dead link.
 */
export function gmailThreadUrl(threadId: string | null | undefined): string | null {
  const id = text(threadId).trim();
  if (!/^[0-9a-f]{12,32}$/i.test(id)) return null;
  return `https://mail.google.com/mail/u/0/#all/${id}`;
}

type ChannelCopy = { label: string; action: string; platform: string | null; logged: boolean };

const CHANNELS: Record<string, ChannelCopy> = {
  instagram: { label: "Instagram DM", action: "Open on Instagram", platform: "Instagram", logged: true },
  facebook: { label: "Facebook message", action: "Open on Facebook", platform: "Facebook", logged: true },
  email: { label: "Email thread", action: "Open email thread", platform: "email", logged: false },
  gmail: { label: "Email thread", action: "Open email thread", platform: "email", logged: false },
  campaign: { label: "Email thread", action: "Open email thread", platform: "email", logged: false },
  phone: { label: "Phone call (logged by hand)", action: "Open source", platform: null, logged: true },
  text: { label: "Text message (logged by hand)", action: "Open source", platform: null, logged: true },
  in_person: { label: "In person (logged by hand)", action: "Open source", platform: null, logged: true },
  website: { label: "Venue website", action: "Open venue site", platform: "website", logged: false },
  venue: { label: "Venue website", action: "Open venue site", platform: "website", logged: false },
  instagram_post: { label: "Instagram post", action: "Open on Instagram", platform: "Instagram", logged: false },
  facebook_post: { label: "Facebook post", action: "Open on Facebook", platform: "Facebook", logged: false },
  youtube: { label: "YouTube video", action: "Open on YouTube", platform: "YouTube", logged: false },
  tiktok: { label: "TikTok post", action: "Open on TikTok", platform: "TikTok", logged: false },
  metricool: { label: "Metricool post", action: "Open post", platform: "Metricool", logged: false },
  social: { label: "Social post", action: "Open post", platform: "social", logged: false },
  calendar: { label: "Band calendar", action: "Open source", platform: null, logged: false },
  manual: { label: "Manual entry", action: "Open source", platform: null, logged: false },
  other: { label: "Logged by hand", action: "Open source", platform: null, logged: true }
};

function channelCopy(channel: string | null | undefined): ChannelCopy {
  const key = text(channel).trim().toLowerCase().replace(/[\s-]+/g, "_");
  return CHANNELS[key] ?? CHANNELS.manual!;
}

function noLinkCopy(copy: ChannelCopy, sample: boolean, noun: string) {
  if (sample) {
    const thing = noun === "post" ? "post" : copy.platform === "email" ? "thread" : "message";
    return copy.platform && copy.platform !== "website" && copy.platform !== "social"
      ? `Sample demo ${noun}: no real ${copy.platform} ${thing} exists`
      : `Sample demo ${noun}: there is no real source to open`;
  }
  if (copy.logged && copy.platform) return `Logged from ${copy.platform}: no direct link saved yet`;
  if (copy.logged) return `${copy.label}: there is no link to open`;
  if (copy.platform === "email") return "Email thread: no link saved for this message";
  if (copy.platform === "website") return "No venue website saved yet";
  if (copy.platform) return `${copy.label}: no direct link saved yet`;
  return "Manual entry: no external link";
}

/**
 * Plain-English provenance for one card: sample label, where it came from,
 * the link to open (external first, then in-app), or why there is none.
 */
export function resolveRecordProvenance(input: ProvenanceInput): RecordProvenance {
  const reason = sampleRecordReason(input);
  const isSample = reason !== null;
  const copy = channelCopy(input.channel);
  const noun = text(input.noun).trim() || "record";
  const external = [input.sourceUrl, input.externalUrl, input.permalink, input.website]
    .map((value) => safeExternalUrl(value))
    .find((value): value is string => value !== null) ?? null;
  const internal = safeInternalHref(input.internalHref);
  const sourceLabel = external && copy === CHANNELS.manual && safeExternalUrl(input.website) === external ? "Venue website" : copy.label;
  let actionLabel: string | null = null;
  if (external) {
    actionLabel = sourceLabel === "Venue website" ? "Open venue site" : copy.action;
  } else if (internal) {
    actionLabel = text(input.internalLabel).trim() || "Open source";
  }
  return {
    isSample,
    sampleBadgeLabel: isSample ? SAMPLE_BADGE_LABEL : null,
    sampleReason: reason,
    sourceLabel,
    actionHref: external ?? internal,
    actionLabel,
    isExternal: external !== null,
    noLinkExplanation: external || internal ? null : noLinkCopy(copy, isSample, noun)
  };
}
