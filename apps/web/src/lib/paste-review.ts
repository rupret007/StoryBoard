import {
  isSavedSetupShow, normalizeUsState, PASTE_REASONS, parsePastedSetup, pastedFactInput, pastedVenueKey, sameSetupName, savedFactText, setupImportPersonSchema,
  setupImportShowSchema, setupImportVenueSchema, setupShowRecord,
  type PastedFactKey, type PastedMonthDay, type PastedShow, type PastedUnused, type SetupImportCounts, type SetupImportCurrent,
  type SetupImportInput, type SetupImportProfile
} from "@storyboard/shared";

/** One found fact the person can correct or remove. `on` means it is part of the save. */
type Found = { id: string; on: boolean; source: string };
export type FactRow = Found & { key: PastedFactKey; value: string; flag: string | null };
export type PersonRow = Found & { name: string; instruments: string; flag: string | null };
export type VenueRow = Found & { name: string; city: string; region: string; flag: string | null };
export type ShowRow = Found & {
  title: string; day: string; time: string; venue: string; place: string; notes: string;
  monthDay: PastedMonthDay | null; flags: PastedShow["flags"]; leftOut: string | null;
};
export type PasteReview = {
  facts: FactRow[]; people: PersonRow[]; venues: VenueRow[]; shows: ShowRow[]; unused: (PastedUnused & { canBeShow: boolean })[]; headings: string[];
};
export type ReviewKind = "facts" | "people" | "venues" | "shows";

export const EMPTY_SETUP: SetupImportCurrent = { profile: null, profileVersion: null, timezone: null, people: [], venues: [], shows: [] };

export function reviewPaste(text: string, options: { today: string; bandName: string; current: SetupImportCurrent }): PasteReview {
  const { current } = options;
  const found = parsePastedSetup(text, { today: options.today, bandName: options.bandName, homeCity: current.profile?.homeCity ?? null });
  return {
    // A value the band already saved wins until the person picks the pasted one.
    facts: found.facts.map((row, index) => ({ ...row, id: `fact-${index}`, on: !savedFactText(row.key, current.profile) })),
    people: found.people.map((row, index) => ({ ...row, id: `person-${index}`, on: true, instruments: row.instruments.join(", ") })),
    venues: found.venues.map((row, index) => ({ ...row, id: `venue-${index}`, on: true, city: row.city ?? "", region: row.region ?? "" })),
    shows: found.shows.map((row, index) => ({
      id: `show-${index}`, on: !row.leftOut, source: row.source, title: row.title ?? "", day: row.day ?? "", time: row.time ?? "",
      venue: row.venue === null ? "" : `venue-${row.venue}`, place: row.city ?? "", notes: row.notes,
      monthDay: row.monthDay, flags: row.flags, leftOut: row.leftOut
    })),
    unused: found.unused.map((row) => ({ ...row, canBeShow: row.reason === PASTE_REASONS.unclear })),
    headings: found.headings
  };
}

/** A line we could not read, kept as a show with every missing fact blank. */
export function showFromLine(line: string, id: string): ShowRow {
  return {
    id, on: true, source: line, title: line.slice(0, 240), day: "", time: "", venue: "", place: "", notes: "",
    monthDay: null, flags: { date: null, time: null, venue: null }, leftOut: null
  };
}

export const hasTown = (venue: VenueRow) => Boolean(venue.city.trim());
/** The venue a show will be linked to: kept in the list, and named with a town. */
export function linkedVenue(review: PasteReview, show: ShowRow) {
  const venue = review.venues.find((row) => row.id === show.venue) ?? null;
  return { venue, saved: Boolean(venue?.on && hasTown(venue)) };
}
export const venueText = (venue: VenueRow) => [venue.name, venue.city, venue.region].map((part) => part.trim()).filter(Boolean).join(", ");
export function showPlace(review: PasteReview, show: ShowRow) {
  const { venue } = linkedVenue(review, show);
  return venue ? venueText(venue) : show.place.trim();
}
export function showTitle(review: PasteReview, show: ShowRow) {
  const { venue } = linkedVenue(review, show);
  return show.title.trim() || venue?.name.trim() || show.place.trim() || "Show";
}

const monthDayText = ({ month, day, weekday }: PastedMonthDay) =>
  `${weekday === null ? "" : `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][weekday]}, `}${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]} ${day}`;
/** What is saved as notes. A day without a year is kept here, so two such shows stay apart. */
export const showNotes = (show: ShowRow) => [
  !show.day && show.monthDay ? `Date on your list: ${monthDayText(show.monthDay)}. Year not recorded.` : "", show.notes.trim()
].filter(Boolean).join("\n") || null;

/** `saved`: the band already has it. `replaces`: the band has a different value. */
export function factState(row: FactRow, current: SetupImportCurrent): "new" | "saved" | "replaces" {
  const before = savedFactText(row.key, current.profile);
  if (!before) return "new";
  const read = pastedFactInput(row.key, row.value);
  const after = read.ok ? savedFactText(row.key, { ...BLANK_PROFILE, ...read.profile }) : "";
  // "Oklahoma" and "OK" are the same home state.
  const state = row.key === "homeRegion" ? normalizeUsState(before) : null;
  return after === before || state && state === normalizeUsState(after) ? "saved" : "replaces";
}
const BLANK_PROFILE: SetupImportProfile = {
  bookingPitch: null, homeCity: null, homeRegion: null, genres: [], typicalDraw: null, setLengthMinutes: null,
  targetCapacityMin: null, targetCapacityMax: null, pressKitUrl: null, liveVideoUrl: null
};
const words = (value: string) => value.split(/[,;\n]/).map((part) => part.trim()).filter(Boolean);
const SHOW_HELP: Record<string, string> = {
  title: "Shorten the title.", day: "Enter a real date.", time: "Enter a real start time.",
  place: "Shorten the place.", notes: "Shorten the notes to 2,000 characters."
};

export type ReviewPlan = {
  /** Everything but the request key, ready to send. */
  input: Omit<SetupImportInput, "requestKey">;
  counts: SetupImportCounts;
  total: number;
  /** Row id to what the person must fix before saving. */
  problems: Record<string, string>;
  /** Row ids the band already has. They are not saved again. */
  already: Set<string>;
};

/** Turns the reviewed rows into exactly what one confirmation saves. */
export function planReview(review: PasteReview, current: SetupImportCurrent, timezone: string): ReviewPlan {
  const problems: ReviewPlan["problems"] = {};
  const already: ReviewPlan["already"] = new Set();
  const input: ReviewPlan["input"] = {
    expectedProfileVersion: current.profileVersion, timezone, profile: {}, people: [], venues: [], shows: []
  };
  const counts: SetupImportCounts = { profile: 0, people: 0, venues: 0, shows: 0 };

  for (const row of review.facts) {
    if (factState(row, current) === "saved") { already.add(row.id); continue; }
    if (!row.on) continue;
    const read = pastedFactInput(row.key, row.value);
    if (!read.ok) { problems[row.id] = read.message; continue; }
    Object.assign(input.profile, read.profile);
    counts.profile += 1;
  }

  for (const row of review.people) {
    if (row.name.trim() && current.people.some((name) => sameSetupName(name, row.name))) { already.add(row.id); continue; }
    if (!row.on) continue;
    const person = { name: row.name.trim(), instruments: words(row.instruments) };
    if (!person.name) problems[row.id] = "Add a name, or remove this person.";
    else if (!setupImportPersonSchema.safeParse(person).success) problems[row.id] = "Shorten the name or the instruments.";
    else if (!input.people.some((other) => sameSetupName(other.name, person.name))) { input.people.push(person); counts.people += 1; }
  }

  const savedVenues = new Set(current.venues.map(pastedVenueKey));
  const position = new Map<string, number>();
  for (const row of review.venues) {
    const saved = savedVenues.has(pastedVenueKey(row));
    if (saved) already.add(row.id);
    if (!row.on) continue;
    if (!row.name.trim()) { problems[row.id] = "Add a name, or remove this venue."; continue; }
    if (!hasTown(row)) continue;
    const venue = { name: row.name.trim(), city: row.city.trim(), region: row.region.trim() || null };
    if (!setupImportVenueSchema.safeParse(venue).success) { problems[row.id] = "Shorten the name or the town."; continue; }
    const key = pastedVenueKey(venue);
    const same = input.venues.findIndex((other) => pastedVenueKey(other) === key);
    position.set(row.id, same < 0 ? input.venues.push(venue) - 1 : same);
    if (same < 0 && !saved) counts.venues += 1;
  }

  for (const row of review.shows) {
    const { venue, saved: linked } = linkedVenue(review, row);
    const index = linked ? position.get(row.venue) ?? null : null;
    const show = {
      title: showTitle(review, row), day: row.day || null, time: row.time || null, venue: index,
      place: index === null ? showPlace(review, row) || null : null, notes: showNotes(row)
    };
    const checked = setupImportShowSchema.safeParse(show);
    const record = checked.success ? setupShowRecord(checked.data, timezone) : null;
    if (checked.success && record?.ok && current.shows.some((saved) => isSavedSetupShow({
      title: show.title, startsAt: record.startsAt, notes: record.notes, place: show.place,
      venue: index === null ? null : { name: venue!.name, city: venue!.city }
    }, saved))) { already.add(row.id); continue; }
    if (!row.on) continue;
    if (!checked.success) problems[row.id] = SHOW_HELP[String(checked.error.issues[0]?.path[0])] ?? "Check this show.";
    else if (!record!.ok) problems[row.id] = record!.message;
    else { input.shows.push(checked.data); counts.shows += 1; }
  }

  return { input, counts, total: counts.profile + counts.people + counts.venues + counts.shows, problems, already };
}

const some = (count: number, one: string, many: string) => count ? [`${count} ${count === 1 ? one : many}`] : [];
export function countsText(counts: Partial<SetupImportCounts>) {
  const parts = [
    ...some(counts.profile ?? 0, "band fact", "band facts"), ...some(counts.people ?? 0, "person", "people"),
    ...some(counts.venues ?? 0, "venue", "venues"), ...some(counts.shows ?? 0, "show", "shows")
  ];
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] ?? "";
}
