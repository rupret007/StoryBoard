import { z } from "zod";
import { bandToday } from "./booking-holds";
import { formatRecordedShowTime } from "./recorded-show-time";
import { draftPlatformCaptions, type SocialVoiceKey } from "./social";
import { instantToDateTimeLocal, isValidIanaTimeZone } from "./zoned-date-time";

export const SHOW_PROMOTION_TASK_PREFIX = "show_promotion_v1:";
export const SHOW_PROMOTION_APPROVAL = "show_promotion_review";

const steps = [
  { key: "announce", days: -25, title: "Announce the show", note: "Review the announcement and get the show listed." },
  { key: "remind", days: -5, title: "Share a week-of reminder", note: "Confirm the time and ticket link before sharing." },
  { key: "day-of", days: 0, title: "Share a day-of reminder", note: "Check doors and set time with the venue." },
  { key: "thank", days: 1, title: "Thank the venue", note: "Check that the show happened before using the thank-you draft. Do not claim attendance unless it is recorded." }
] as const;

export type ShowPromotionStepKey = (typeof steps)[number]["key"];

export function showPromotionTaskKey(eventId: string, step: ShowPromotionStepKey) {
  return `${SHOW_PROMOTION_TASK_PREFIX}${eventId}:${step}`;
}

export function showPromotionHref(eventId: string, step?: string) {
  const hash = steps.some(({ key }) => key === step) ? `?step=${step}#${step}` : "";
  return `/operations/events/${encodeURIComponent(eventId)}/promotion${hash}`;
}

export const showPromotionDetailsSchema = z.object({
  ticketUrl: z.url({ protocol: /^https?$/ }).max(500).refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password;
  }).optional(),
  ticketType: z.enum(["Tickets", "Presale", "VIP", "Free", "Sold Out"]).optional(),
  venueHandle: z.string().trim().regex(/^@[A-Za-z0-9._-]{1,60}$/).optional()
}).strict().refine((value) => Boolean(value.ticketUrl) === Boolean(value.ticketType), {
  message: "Enter a ticket link and choose its type together."
});

export type ShowPromotionDetails = z.infer<typeof showPromotionDetailsSchema>;

type PromotionShow = {
  type: string;
  status: string;
  title: string;
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
  doorsAt?: Date | string | null;
  setAt?: Date | string | null;
  timezone?: string | null;
  bandName: string;
  voice: SocialVoiceKey;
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

type ListingField = { label: string; value: string | null; required?: true };

function localParts(instant: string | Date | null | undefined, timeZone: string) {
  if (!instant) return null;
  const local = instantToDateTimeLocal(instant, timeZone);
  if (!local.ok) return null;
  const [date, time] = local.value.split("T");
  return { date: date!, time: time! };
}

export function showCaptionTime(
  show: Pick<PromotionShow, "startsAt" | "doorsAt" | "setAt" | "timezone">,
  fallback: string
) {
  const timeZone = show.timezone?.trim();
  if (!timeZone || !isValidIanaTimeZone(timeZone) || (!show.doorsAt && !show.setAt)) return fallback;
  const doors = show.doorsAt ? new Date(show.doorsAt) : null;
  const start = new Date(show.setAt ?? show.startsAt ?? "");
  if (!Number.isFinite(start.getTime()) || (doors && !Number.isFinite(doors.getTime()))) return fallback;

  const day = new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "full" });
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const lines = [day.format(doors ?? start)];
  if (doors) {
    lines.push(`Doors at ${clock.format(doors)}`);
    if (day.format(doors) !== day.format(start)) lines.push(day.format(start));
  }
  lines.push(`Music at ${clock.format(start)}`);
  return lines.join("\n");
}

function shiftDate(day: string, offset: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function showPromotionDeadline(showOn: string, key: ShowPromotionStepKey) {
  return shiftDate(showOn, steps.find((step) => step.key === key)!.days);
}

function listing(fields: Record<string, string | null | undefined>, required: string[]): ListingField[] {
  return Object.entries(fields).map(([label, value]) => ({
    label, value: value?.trim() || null, ...(required.includes(label) ? { required: true as const } : {})
  }));
}

function xDraft(message: string, link: string | undefined) {
  // Count every non-ASCII code point as two and reserve 23 for a t.co link.
  const limit = link ? 256 : 280;
  let weight = 0;
  let text = "";
  for (const char of message) {
    weight += /^[\x00-\x7f]$/.test(char) ? 1 : 2;
    if (weight > limit - 3) return `${text.trimEnd()}...${link ? ` ${link}` : ""}`;
    text += char;
  }
  return link ? `${text} ${link}` : text;
}

export function buildShowPromotion(show: PromotionShow, details: ShowPromotionDetails = {}) {
  if (show.type !== "gig" || !["confirmed", "completed"].includes(show.status)) {
    throw new Error("Open a confirmed show to prepare promotion.");
  }
  const timezone = show.timezone?.trim();
  const start = timezone && isValidIanaTimeZone(timezone) ? localParts(show.startsAt, timezone) : null;
  if (!timezone || !start || !show.startsAt) {
    throw new Error("Add the public show start time and venue timezone in Band Operations.");
  }
  const title = show.title.trim();
  const band = show.bandName.trim();
  const location = show.locationName?.trim() || show.venue?.name.trim();
  if (!title || !band || !location) throw new Error("Add the public show name, band and venue first.");
  const venue = location.toLowerCase() === show.venue?.name.trim().toLowerCase() ? show.venue : null;
  const address = show.address?.trim() || venue?.addressLine;
  const locality = !show.address?.trim() || show.address.trim() === venue?.addressLine?.trim() ? venue : null;
  const startLabel = formatRecordedShowTime(new Date(show.startsAt).toISOString(), timezone);
  const doors = localParts(show.doorsAt, timezone);
  const end = localParts(show.endsAt, timezone);
  const ticketUrl = details.ticketUrl;
  const eventLine = `${band} at ${location}`;
  const captionTime = showCaptionTime(show, startLabel);
  const emailDetails = [eventLine, captionTime, address].filter(Boolean).join("\n");
  const publicDetails = [eventLine, startLabel, address, doors && `Doors ${doors.date === start.date ? "" : `${doors.date} `}${doors.time}`]
    .filter(Boolean).join("\n");
  const tagNote = details.venueHandle
    ? `Check ${details.venueHandle} on each platform and tag the venue before publishing.`
    : `Find and verify ${location}’s official account on each platform before tagging it.`;

  const hooks = {
    announce: "We have a show coming up.",
    remind: "A reminder about this week's show.",
    "day-of": "The show is today.",
    thank: `Thank you, ${location}, for having us.`
  };
  const subjects = { announce: "Upcoming show", remind: "This week's show", "day-of": "Today's show", thank: "Thank you" };

  const schedule = steps.map((step) => {
    const after = step.key === "thank";
    const link = after ? undefined : ticketUrl;
    const social = draftPlatformCaptions({
      voice: show.voice,
      note: hooks[step.key],
      mediaKind: "photo",
      show: after ? null : { name: eventLine, place: locality?.city ?? null, startsAt: captionTime, ticketUrl: link }
    });
    const instagram = social.find((row) => row.platform === "instagram")!.caption;
    const facebook = social.find((row) => row.platform === "facebook")!.caption;
    return {
      ...step,
      dueOn: showPromotionDeadline(start.date, step.key),
      drafts: {
        instagram,
        facebook,
        x: xDraft(after ? hooks.thank : `${captionTime} · ${eventLine}`, link),
        email: `Subject: ${subjects[step.key]} - ${band}\n\n${[
          hooks[step.key], !after && emailDetails, link, band
        ].filter(Boolean).join("\n\n")}`
      }
    };
  });

  return {
    title,
    startLabel,
    showOn: start.date,
    timezone,
    tagNote,
    steps: schedule,
    listings: {
      bandsintown: listing({
        "Artist Name": band,
        "Event Name": title,
        Venue: location,
        Address: address,
        City: locality?.city,
        Region: locality?.region,
        Country: locality?.country,
        "Postal Code": null,
        "Start Date": start.date,
        "Start Time": start.time,
        Timezone: timezone,
        "Ticket Link": ticketUrl,
        "Ticket Type": details.ticketType,
        "On-Sale Date": null,
        "On-Sale Time": null,
        Lineup: null,
        Description: publicDetails,
        "Event Image": null
      }, ["Artist Name", "Venue", "City", "Country", "Start Date", "Start Time", "Timezone"]),
      songkick: listing({
        "Event type": "Concert",
        Artist: band,
        Headliner: null,
        Lineup: null,
        Venue: location,
        Address: address,
        City: locality?.city,
        Country: locality?.country,
        Date: start.date,
        "Start time": start.time,
        "Doors time": doors ? `${doors.date} ${doors.time}` : null,
        "Ticket link": ticketUrl
      }, ["Headliner", "Venue", "City", "Country", "Date"]),
      eventPost: listing({
        Title: title,
        Venue: location,
        Address: [address, locality?.city, locality?.region, locality?.country].filter(Boolean).join(", "),
        Starts: `${start.date} ${start.time}`,
        Ends: end ? `${end.date} ${end.time}` : null,
        Timezone: timezone,
        Description: publicDetails,
        "Ticket link": ticketUrl
      }, ["Title", "Venue", "Address", "Starts"])
    }
  };
}

export type ShowPromotion = ReturnType<typeof buildShowPromotion>;

// Keep the clock out of the approved content. Read and prepare use the same venue calendar.
export function showPromotionWindow(kit: ShowPromotion, startsAt: Date, completed: boolean, now: Date) {
  const today = bandToday(now, kit.timezone);
  const remaining: ShowPromotionStepKey[] = [];
  if (startsAt <= now) {
    if (completed) remaining.push("thank");
  } else if (!completed) {
    if (today < showPromotionDeadline(kit.showOn, "remind")) remaining.push("announce");
    if (today < kit.showOn) remaining.push("remind");
    remaining.push("day-of", "thank");
  }
  return { today, remaining, started: startsAt <= now };
}

export const showPromotionPrepareSchema = z.object({
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
  details: showPromotionDetailsSchema
}).strict();

export type ShowPromotionPrepare = z.infer<typeof showPromotionPrepareSchema>;

export type ShowPromotionWorkspace = {
  kit: ShowPromotion;
  timing: ReturnType<typeof showPromotionWindow>;
  details: ShowPromotionDetails;
  revision: string;
  approval: { id: string; status: "pending" | "approved" | "rejected" } | null;
  needsRefresh: boolean;
  previousStartLabel?: string;
  tasks: { key: ShowPromotionStepKey; id: string; dueOn: string | null; status: string }[];
};

export function showPromotionCampaignSteps({ kit, timing, tasks, needsRefresh }: ShowPromotionWorkspace) {
  const history = !timing.remaining.length || timing.remaining[0] === "thank";
  // Keep the post-show history, but only offer upcoming drafts on their effective campaign dates.
  return kit.steps.map(step => {
    const task = tasks.find(({ key }) => key === step.key);
    const current = timing.remaining.includes(step.key);
    const suggested = current && step.dueOn < timing.today ? timing.today : step.dueOn;
    const due = needsRefresh ? suggested : task?.dueOn ?? suggested;
    return { step, task, current, due, suggested };
  }).filter(({ current, due }) => history || (current && due >= timing.today));
}
