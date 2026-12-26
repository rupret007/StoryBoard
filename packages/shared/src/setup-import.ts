import { z } from "zod";
import { clockLabel, PASTE_MAX_PEOPLE, PASTE_MAX_SHOWS, pastedVenueKey, type PastedFactKey } from "./paste-setup";
import { artistBookingProfileSchema } from "./schemas/booking-acquisition";
import { dateTimeLocalToIso, isValidIanaTimeZone } from "./zoned-date-time";

/** What a person confirms on the paste review screen. The pasted text itself is never sent. */

const PROFILE_FIELDS = new Set([
  "bookingPitch", "homeCity", "homeRegion", "genres", "typicalDraw", "setLengthMinutes",
  "targetCapacityMin", "targetCapacityMax", "pressKitUrl", "liveVideoUrl"
]);
const text = (max: number) => z.string().trim().min(1).max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Use a real date.");

export const setupImportPersonSchema = z.strictObject({ name: text(160), instruments: z.array(text(80)).max(20) });
export const setupImportVenueSchema = z.strictObject({ name: text(240), city: text(120), region: text(120).nullable() });
export const setupImportShowSchema = z.strictObject({
  title: text(240),
  day: day.nullable(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable(),
  /** Position in `venues`. */
  venue: z.int().min(0).nullable(),
  /** Place name kept on the show when no venue is saved for it. */
  place: text(240).nullable(),
  notes: text(2_000).nullable()
});

export const setupImportSchema = z.strictObject({
  requestKey: z.uuid(),
  /** `updatedAt` of the booking profile the person reviewed, or null when there was none. */
  expectedProfileVersion: z.string().datetime().nullable(),
  timezone: text(80).refine(isValidIanaTimeZone, "Choose a timezone from the list."),
  profile: artistBookingProfileSchema,
  people: z.array(setupImportPersonSchema).max(PASTE_MAX_PEOPLE),
  venues: z.array(setupImportVenueSchema).max(PASTE_MAX_SHOWS),
  shows: z.array(setupImportShowSchema).max(PASTE_MAX_SHOWS)
}).superRefine((value, context) => {
  const extra = Object.keys(value.profile).filter((key) => !PROFILE_FIELDS.has(key));
  if (extra.length) context.addIssue({ code: "custom", path: ["profile"], message: `Not part of a paste: ${extra.join(", ")}` });
  value.shows.forEach((show, index) => {
    if (show.venue !== null && show.venue >= value.venues.length) context.addIssue({ code: "custom", path: ["shows", index, "venue"], message: "Unknown venue" });
  });
  if (!Object.keys(value.profile).length && !value.people.length && !value.venues.length && !value.shows.length) {
    context.addIssue({ code: "custom", message: "Choose at least one fact to save." });
  }
});

export type SetupImportInput = z.infer<typeof setupImportSchema>;
export type SetupImportShow = z.infer<typeof setupImportShowSchema>;
export type SetupImportProfile = {
  bookingPitch: string | null; homeCity: string | null; homeRegion: string | null; genres: string[];
  typicalDraw: number | null; setLengthMinutes: number | null; targetCapacityMin: number | null;
  targetCapacityMax: number | null; pressKitUrl: string | null; liveVideoUrl: string | null;
};
export type SavedSetupShow = {
  title: string; startsAt: string | null; venue: { name: string; city: string | null } | null; place: string | null; notes: string | null;
};
/** What the band already has, so the review can say so before anything is saved. */
export type SetupImportCurrent = {
  profile: SetupImportProfile | null;
  profileVersion: string | null;
  timezone: string | null;
  people: string[];
  venues: { name: string; city: string; region: string | null }[];
  shows: SavedSetupShow[];
};
export type SetupImportCounts = { profile: number; people: number; venues: number; shows: number };
export type SetupImportResult = { saved: SetupImportCounts; already: Omit<SetupImportCounts, "profile">; repeat: boolean };

const same = (value: string | null | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export const sameSetupName = (left: string, right: string) => same(left) === same(right);

const longDay = (value: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
  .format(new Date(`${value}T00:00:00Z`));

/** A show gets a calendar time only from a date and a start time. With one of the two, the known half is kept in its notes. */
export function setupShowRecord(show: Pick<SetupImportShow, "day" | "time" | "notes">, timezone: string):
  { ok: true; startsAt: string | null; notes: string | null } | { ok: false; message: string } {
  if (show.day && show.time) {
    const local = dateTimeLocalToIso(`${show.day}T${show.time}`, timezone);
    return local.ok ? { ok: true, startsAt: local.value, notes: show.notes } : { ok: false, message: local.message };
  }
  const known = show.day ? `Show date: ${longDay(show.day)}. Start time not recorded.`
    : show.time ? `Start time: ${clockLabel(show.time)}. Full date not recorded.` : null;
  return { ok: true, startsAt: null, notes: [known, show.notes].filter(Boolean).join("\n") || null };
}

export function isSavedSetupShow(show: SavedSetupShow, saved: SavedSetupShow) {
  const sameVenue = Boolean(show.venue && saved.venue) && pastedVenueKey(show.venue!) === pastedVenueKey(saved.venue!);
  if (show.startsAt) return show.startsAt === saved.startsAt && (sameVenue || same(show.title) === same(saved.title));
  return !saved.startsAt && same(show.title) === same(saved.title) && same(show.notes) === same(saved.notes) &&
    (sameVenue || !show.venue && !saved.venue && same(show.place) === same(saved.place));
}

const whole = (value: string) => /^\d[\d,]*$/.test(value.trim()) ? Number(value.replace(/[,\s]/g, "")) : null;
const FACT_HELP: Record<PastedFactKey, string> = {
  bookingPitch: "Keep the bio under 4,000 characters.",
  homeCity: "Enter one town.",
  homeRegion: "Enter one state or region.",
  genres: "Enter up to 12 genres with commas between them.",
  typicalDraw: "Enter a whole number, such as 80.",
  setLengthMinutes: "Enter minutes as a whole number, such as 45.",
  targetCapacity: "Enter two numbers, smallest first, such as 100 to 300.",
  pressKitUrl: "Enter a full web address that starts with https://.",
  liveVideoUrl: "Enter a full web address that starts with https://."
};

/** Turns one reviewed value into booking profile fields, or says how to fix it. */
export function pastedFactInput(key: PastedFactKey, value: string): { ok: true; profile: Partial<SetupImportProfile> } | { ok: false; message: string } {
  const clean = value.trim();
  const fail = { ok: false as const, message: FACT_HELP[key] };
  let profile: Partial<SetupImportProfile>;
  if (!clean) return fail;
  if (key === "genres") profile = { genres: [...new Set(clean.split(/[,;\n]/).map((genre) => genre.trim()).filter(Boolean))] };
  else if (key === "typicalDraw" || key === "setLengthMinutes") {
    const count = whole(clean);
    if (count === null) return fail;
    profile = { [key]: count };
  } else if (key === "targetCapacity") {
    const pair = /^(\d[\d,]*)\s*(?:-|–|—|to|and)\s*(\d[\d,]*)$/i.exec(clean);
    if (!pair) return fail;
    profile = { targetCapacityMin: whole(pair[1]!), targetCapacityMax: whole(pair[2]!) };
  } else if (key === "pressKitUrl" || key === "liveVideoUrl") {
    if (!z.httpUrl().safeParse(clean).success) return fail;
    profile = { [key]: clean };
  } else {
    if ((key === "homeCity" || key === "homeRegion") && (clean.length > 120 || clean.includes("\n"))) return fail;
    profile = { [key]: clean };
  }
  return artistBookingProfileSchema.safeParse(profile).success ? { ok: true, profile } : fail;
}

/** The band's saved value for one fact, as text a person can compare. */
export function savedFactText(key: PastedFactKey, profile: SetupImportProfile | null): string {
  if (!profile) return "";
  if (key === "genres") return profile.genres.join(", ");
  if (key === "targetCapacity") {
    const { targetCapacityMin: min, targetCapacityMax: max } = profile;
    return min && max ? `${min} to ${max}` : min ? `${min} or more` : max ? `up to ${max}` : "";
  }
  const value = profile[key];
  return value === null || value === undefined ? "" : String(value);
}
