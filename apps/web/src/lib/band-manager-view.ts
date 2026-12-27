import {
  showDayEffectiveEndMs,
  describeInstantDay,
  describeTaskDueDate,
  sanitizeMailtoHref,
  sanitizeOperatorHref,
  sanitizeTelHref
} from "@storyboard/shared";

/** Read-only shapes for the band-manager phone screens. No sample venues or amounts. */

export type TodayNextShow = {
  artistId: string;
  artistName: string;
  id: string;
  title: string;
  startsAt: string;
  timezone: string | null;
  locationName: string | null;
  status: string;
};

export type TodayKpi = {
  id: "needs-tap" | "holds" | "upcoming";
  label: string;
  value: number;
};

const PIPELINE_RANK: Record<string, number> = {
  hold: 5,
  confirmed: 4,
  offer: 3,
  conversation: 3,
  outreach: 3,
  target: 1,
  closed: 0
};

export type VenuePipelineStage = "pitched" | "hold" | "booked" | "re_pitch" | "open";

export const VENUE_PIPELINE_FILTERS = [
  { id: "all", label: "All" },
  { id: "pitched", label: "Pitched" },
  { id: "hold", label: "Hold" },
  { id: "booked", label: "Booked" },
  { id: "re_pitch", label: "Re-pitch" }
] as const;

export type VenuePipelineFilter = (typeof VENUE_PIPELINE_FILTERS)[number]["id"];

export type VenuePipelineOpportunity = {
  artistId?: string | null;
  venueId?: string | null;
  stage: string;
  updatedAt?: string | null;
};

export type VenuePipelineInput = {
  id: string;
  artistId?: string | null;
  name: string;
  city?: string | null;
  region?: string | null;
  nextContactAt?: string | null;
  doNotContact?: boolean;
};

export type VenuePipelineRow = {
  id: string;
  name: string;
  cityLine: string;
  stage: VenuePipelineStage | null;
  stageLabel: string | null;
  lastTouch: string;
  nextRepitch: string;
  doNotContact: boolean;
};

export type ShowDayEventPick = {
  id: string;
  artistId?: string | null;
  type: string;
  status: string;
  startsAt?: string | null;
  endsAt?: string | null;
  curfewAt?: string | null;
};

export type ShowDayTimelineSlot = { key: string; label: string; time: string };

export type ShowDayNote = { label: string; title: string; detail: string; href?: string };

export type SettlementSnapshot = {
  currency: string;
  terms: { guaranteeMinor?: number | null; bonusMinor?: number | null } | null;
  expenseMinor: number;
  grossMinor: number | null;
  netMinor: number | null;
  splits: { bandMemberId: string; name: string; basisPoints: number; amountMinor: number | null }[];
  settlement: { status: string } | null;
};

export type SettlementLine = { label: string; value: string; tone?: "positive" | "negative" };

export type SettlementPanel = {
  status: string;
  lines: SettlementLine[];
  splits: { id: string; label: string; amount: string }[];
  even: string | null;
  empty: string | null;
  href: string;
};

const STAGE_LABEL: Record<VenuePipelineStage, string> = {
  pitched: "Pitched",
  hold: "Hold",
  booked: "Booked",
  re_pitch: "Re-pitch",
  open: "Open"
};

/** Central, the same band-local fallback `BAND_SHOW_TIME_ZONE` uses in band-local-time.ts. */
export const HOME_COMMAND_ZONE = "America/Chicago";

/**
 * Home's command date is read in the band's zone, never the reader's device zone:
 * the server and the phone must write the same day for the same instant, or React
 * reports a hydration mismatch (error 418) for a member whose phone is elsewhere.
 */
export function commandDate(now: Date) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short", month: "short", day: "numeric", timeZone: HOME_COMMAND_ZONE
  }).format(now);
}

export function commandDateValue(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: HOME_COMMAND_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const read = (type: string) => parts.find((part) => part.type === type)?.value;
  const year = read("year");
  const month = read("month");
  const day = read("day");
  return year && month && day ? `${year}-${month}-${day}` : "";
}

export function countTodayHolds(bands: readonly { artistId: string; items: readonly { kind: string }[] }[], artistId: string) {
  const pool = artistId ? bands.filter((band) => band.artistId === artistId) : bands;
  return pool.reduce((total, band) => total + band.items.filter((item) => item.kind === "hold_expiring").length, 0);
}

export function todayKpis(needsTap: number, holds: number, upcoming: number): TodayKpi[] {
  return [
    { id: "needs-tap", label: "Needs tap", value: needsTap },
    { id: "holds", label: "Holds", value: holds },
    { id: "upcoming", label: "Upcoming show", value: upcoming }
  ];
}

export function soonestNextShow<T extends { artistId: string; startsAt: string }>(shows: readonly T[], artistId: string): T | null {
  const pool = (artistId ? shows.filter((show) => show.artistId === artistId) : shows)
    .filter((show) => Number.isFinite(Date.parse(show.startsAt)));
  pool.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.artistId.localeCompare(b.artistId));
  return pool[0] ?? null;
}

function validZone(timezone: string | null | undefined) {
  if (!timezone) return null;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone;
  } catch {
    return null;
  }
}

function zonedDay(iso: string, timezone: string | null | undefined) {
  const instant = new Date(iso);
  if (!Number.isFinite(instant.getTime())) return null;
  const zone = validZone(timezone) ?? "UTC";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const read = (type: string) => parts.find((part) => part.type === type)?.value;
  const year = read("year");
  const month = read("month");
  const day = read("day");
  return year && month && day ? `${year}-${month}-${day}` : null;
}

export function showDayZoneNote(timezone: string | null | undefined) {
  if (!timezone) return "Times shown in UTC because no timezone is recorded.";
  return validZone(timezone) ? null : "Recorded timezone is invalid. Times shown in UTC.";
}

export function showClock(value: string | null | undefined, timezone: string | null | undefined) {
  if (!value) return "-";
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return "Invalid";
  const zone = validZone(timezone) ?? "UTC";
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(instant);
}

// The two-week schedule can include a hold or draft before the next confirmed gig.
export function homeShowLabel(status: string, confirmedLabel: string) {
  if (status === "confirmed") return confirmedLabel;
  return status === "hold" ? "Show on hold" : showDayStatus(status).label;
}

export function showDayKicker(startsAt: string | null | undefined, timezone: string | null | undefined, now: Date) {
  if (!startsAt) return "Show day";
  const showDay = zonedDay(startsAt, timezone);
  const today = zonedDay(now.toISOString(), timezone);
  if (!showDay || !today) return "Show day";
  const diff = Math.round((Date.parse(`${showDay}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (diff === 0) return "Show today";
  if (diff === 1) return "Show tomorrow";
  if (diff === -1) return "Show yesterday";
  return diff > 1 ? "Upcoming show" : "Past show";
}

export function showDayDate(startsAt: string | null | undefined, timezone: string | null | undefined) {
  if (!startsAt) return null;
  const instant = new Date(startsAt);
  if (!Number.isFinite(instant.getTime())) return "Date not recorded";
  const zone = validZone(timezone) ?? "UTC";
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: zone }).format(instant);
}

export function showDayTimeline(event: {
  loadInAt?: string | null | undefined;
  soundcheckAt?: string | null | undefined;
  doorsAt?: string | null | undefined;
  setAt?: string | null | undefined;
  curfewAt?: string | null | undefined;
  timezone?: string | null | undefined;
}): ShowDayTimelineSlot[] {
  const zone = event.timezone ?? null;
  return [
    { key: "load-in", label: "Load-in", time: showClock(event.loadInAt, zone) },
    { key: "soundcheck", label: "Soundcheck", time: showClock(event.soundcheckAt, zone) },
    { key: "doors", label: "Doors", time: showClock(event.doorsAt, zone) },
    { key: "set", label: "Set", time: showClock(event.setAt, zone) },
    { key: "curfew", label: "Curfew", time: showClock(event.curfewAt, zone) }
  ];
}

export type ShowDayLineupPerson = {
  id: string;
  name: string;
  role: string;
  availability: string;
};

const LINEUP_AVAILABILITY: Record<string, string> = {
  available: "Coming",
  tentative: "Maybe",
  unavailable: "Can't make it",
  unknown: "No answer yet"
};

function lineupRole(person: {
  assignment?: string | null;
  bandMember?: { instruments?: readonly string[] | null; roles?: readonly string[] | null } | null;
}) {
  const assignment = person.assignment?.trim();
  if (assignment) return assignment;
  const instruments = (person.bandMember?.instruments ?? []).map((item) => item.trim()).filter(Boolean);
  if (instruments.length) return instruments.join(", ");
  const roles = (person.bandMember?.roles ?? []).map((item) => item.trim()).filter(Boolean);
  if (roles.length) return roles.join(", ");
  return "Role not set";
}

/** Compact read-only lineup for Show Day. Missing names are skipped. */
export function showDayLineup(participants: readonly {
  id: string;
  response?: string | null;
  assignment?: string | null;
  bandMember?: { name?: string | null; instruments?: readonly string[] | null; roles?: readonly string[] | null } | null;
}[] | null | undefined): ShowDayLineupPerson[] {
  if (!participants?.length) return [];
  const rows: ShowDayLineupPerson[] = [];
  for (const person of participants) {
    const name = person.bandMember?.name?.trim();
    if (!name || !person.id) continue;
    const response = person.response?.trim() || "unknown";
    rows.push({
      id: person.id,
      name,
      role: lineupRole(person),
      availability: LINEUP_AVAILABILITY[response] ?? response.replaceAll("_", " ")
    });
  }
  return rows;
}

export function showDayStatus(status: string): { label: string; tone: "success" | "warning" | "neutral" | "danger" } {
  if (status === "confirmed") return { label: "Confirmed", tone: "success" };
  if (status === "hold") return { label: "Hold", tone: "warning" };
  if (status === "completed") return { label: "Completed", tone: "neutral" };
  if (status === "cancelled") return { label: "Cancelled", tone: "danger" };
  if (status === "draft") return { label: "Draft", tone: "neutral" };
  return { label: status.replaceAll("_", " ") || "Status not recorded", tone: "neutral" };
}

export type ShowSheetInput = {
  title?: string | null | undefined;
  startsAt?: string | null | undefined;
  timezone?: string | null | undefined;
  venueName?: string | null | undefined;
  city?: string | null | undefined;
  locationName?: string | null | undefined;
  loadInAt?: string | null | undefined;
  soundcheckAt?: string | null | undefined;
  doorsAt?: string | null | undefined;
  setAt?: string | null | undefined;
  curfewAt?: string | null | undefined;
  contactName?: string | null | undefined;
  contactRole?: string | null | undefined;
  parkingNotes?: string | null | undefined;
  showNotes?: string | null | undefined;
  stagePath?: string | null | undefined;
  /** Browser origin only. Never a request Host header. */
  appOrigin?: string | null | undefined;
};

function recordedSheetLine(value: string | null | undefined) {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === "undefined" || trimmed === "null") return null;
  return trimmed;
}

const STAGE_ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;

function hasAsciiControl(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

/**
 * Turn a same-app Stage Mode path into a link for a group text.
 * Only a single-slash relative path may receive an http(s) origin.
 * Protocol-relative paths such as `//evil.example` stay out of the sheet.
 */
export function resolveStageModeUrl(stagePath: string | null | undefined, appOrigin?: string | null) {
  const path = recordedSheetLine(stagePath);
  if (!path || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || /\s/.test(path) || path.includes("://") || hasAsciiControl(path)) return null;
  const origin = appOrigin?.trim().replace(/\/+$/, "") ?? "";
  if (!origin) return path;
  if (!STAGE_ORIGIN.test(origin)) return path;
  return `${origin}${path}`;
}

/** Swap a relative Stage Mode line for a full URL when the browser origin is known. */
export function showSheetForClipboard(sheet: string, stagePath: string | null | undefined, appOrigin?: string | null) {
  const rows = sheet.split("\n").filter((row) => !row.startsWith("Stage mode: //"));
  const relative = resolveStageModeUrl(stagePath, "");
  const absolute = resolveStageModeUrl(stagePath, appOrigin);
  if (!relative || !absolute || absolute === relative) return rows.join("\n");
  const line = `Stage mode: ${relative}`;
  return rows.map((row) => (row === line ? `Stage mode: ${absolute}` : row)).join("\n");
}

/** Plain-text show sheet for a group text. Missing fields are omitted. Nothing is sent. */
export function formatShowSheet(input: ShowSheetInput) {
  const zone = input.timezone;
  const lines: string[] = [];
  const title = recordedSheetLine(input.title);
  if (title) lines.push(title);
  if (recordedSheetLine(input.startsAt)) {
    const date = showDayDate(input.startsAt, zone);
    if (date && date !== "Date not recorded") lines.push(date);
  }
  const venue = [recordedSheetLine(input.venueName), recordedSheetLine(input.city)].filter((part): part is string => Boolean(part));
  const place = venue.length ? venue.join(" · ") : recordedSheetLine(input.locationName);
  if (place) lines.push(place);
  const clocks: [string, string | null | undefined][] = [
    ["Load-in", input.loadInAt],
    ["Soundcheck", input.soundcheckAt],
    ["Doors", input.doorsAt],
    ["Set", input.setAt],
    ["Curfew", input.curfewAt]
  ];
  for (const [label, value] of clocks) {
    if (!recordedSheetLine(value)) continue;
    const time = showClock(value, zone);
    if (!time || time === "-" || time === "Invalid") continue;
    lines.push(`${label}: ${time}`);
  }
  const contact = recordedSheetLine(input.contactName);
  const role = recordedSheetLine(input.contactRole);
  if (contact && role) lines.push(`Day-of: ${contact} · ${role}`);
  else if (contact) lines.push(`Day-of: ${contact}`);
  const parking = recordedSheetLine(input.parkingNotes);
  if (parking) lines.push(`Parking: ${parking}`);
  const notes = recordedSheetLine(input.showNotes);
  if (notes) lines.push(`Show notes: ${notes}`);
  const stage = resolveStageModeUrl(input.stagePath, input.appOrigin);
  if (stage) lines.push(`Stage mode: ${stage}`);
  return lines.join("\n");
}

export function showDayNotes(input: {
  contact?: { fullName?: string | null | undefined; role?: string | null | undefined; phone?: string | null | undefined; email?: string | null | undefined } | null;
  productionNotes?: string | null | undefined;
  parkingNotes?: string | null | undefined;
  hospitalityNotes?: string | null | undefined;
  travelNotes?: string | null | undefined;
  guestListNotes?: string | null | undefined;
  stagePlotUrl?: string | null | undefined;
  inputListUrl?: string | null | undefined;
}): ShowDayNote[] {
  const notes: ShowDayNote[] = [];
  const contact = input.contact;
  if (contact?.fullName?.trim()) {
    const phone = sanitizeTelHref(contact.phone);
    const email = sanitizeMailtoHref(contact.email);
    notes.push({
      label: "Day-of",
      title: contact.fullName.trim(),
      detail: contact.role?.trim() || "Day-of contact",
      ...(phone ? { href: phone } : email ? { href: email } : {})
    });
  }
  const text = (label: string, title: string, value?: string | null) => {
    const detail = value?.trim();
    if (detail) notes.push({ label, title, detail });
  };
  text("Stage", "Stage notes", input.productionNotes);
  text("Load-in", "Parking", input.parkingNotes);
  text("Hospitality", "Hospitality", input.hospitalityNotes);
  text("Travel", "Travel", input.travelNotes);
  text("Guests", "Guest list", input.guestListNotes);
  const plot = sanitizeOperatorHref(input.stagePlotUrl);
  if (plot) notes.push({ label: "Gear", title: "Stage plot", detail: "Open the saved file", href: plot });
  const inputs = sanitizeOperatorHref(input.inputListUrl);
  if (inputs) notes.push({ label: "Gear", title: "Input list", detail: "Open the saved file", href: inputs });
  return notes;
}

function formatMinor(minor: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
  } catch {
    return `${currency} ${(minor / 100).toFixed(2)}`;
  }
}

const SETTLEMENT_STATUS: Record<string, string> = {
  draft: "Draft",
  ready: "Ready",
  finalized: "Finalized",
  voided: "Voided"
};

/** Saved settlement figures only. Missing terms stay missing. */
export function settlementPanel(sheet: SettlementSnapshot | null, eventId: string, loadError: boolean): SettlementPanel {
  const href = `/operations?tab=deals&event=${encodeURIComponent(eventId)}&focus=money`;
  if (loadError || !sheet) {
    return { status: "Unavailable", lines: [], splits: [], even: null, empty: "Settlement could not be loaded. Refresh to try again.", href };
  }
  const recorded = sheet.settlement != null || sheet.terms != null || sheet.expenseMinor > 0 || sheet.grossMinor != null || sheet.netMinor != null;
  if (!recorded) {
    return { status: "Not saved", lines: [], splits: [], even: null, empty: "No settlement terms are recorded yet.", href };
  }
  const money = (minor: number) => formatMinor(minor, sheet.currency);
  const lines: SettlementLine[] = [];
  if (typeof sheet.terms?.guaranteeMinor === "number") lines.push({ label: "Guarantee", value: money(sheet.terms.guaranteeMinor) });
  if (typeof sheet.terms?.bonusMinor === "number") {
    lines.push({
      label: "Bonus",
      value: sheet.terms.bonusMinor > 0 ? `+${money(sheet.terms.bonusMinor)}` : money(sheet.terms.bonusMinor),
      ...(sheet.terms.bonusMinor > 0 ? { tone: "positive" as const } : {})
    });
  }
  lines.push({
    label: "Expenses",
    value: sheet.expenseMinor > 0 ? `-${money(sheet.expenseMinor)}` : money(sheet.expenseMinor),
    ...(sheet.expenseMinor > 0 ? { tone: "negative" as const } : {})
  });
  if (typeof sheet.netMinor === "number") lines.push({ label: "Net", value: money(sheet.netMinor) });
  else if (typeof sheet.grossMinor === "number") lines.push({ label: "Gross", value: money(sheet.grossMinor) });
  const splits = sheet.splits.map((split) => ({
    id: split.bandMemberId,
    label: `${split.name} · ${split.basisPoints / 100}%`,
    amount: split.amountMinor == null ? "Not saved" : money(split.amountMinor)
  }));
  const amounts = sheet.splits.map((split) => split.amountMinor);
  const even = sheet.splits.length > 1 && amounts.every((amount) => amount != null && amount === amounts[0])
    ? `${money(amounts[0]!)} × ${sheet.splits.length} members`
    : null;
  return {
    status: sheet.settlement ? (SETTLEMENT_STATUS[sheet.settlement.status] ?? sheet.settlement.status) : "Not saved",
    lines,
    splits,
    even,
    empty: null,
    href
  };
}

export function advanceSheetHref(eventId: string) {
  return `/operations?tab=deals&event=${encodeURIComponent(eventId)}#advance-packet`;
}

export { showDayEffectiveEndMs };

export function pickShowDayEvent<T extends ShowDayEventPick>(events: readonly T[], requestedId: string | undefined, now: Date, artistId?: string | null): T | null {
  const scoped = artistId ? events.filter((event) => sameOpenBand(event.artistId, artistId)) : events;
  if (requestedId) return scoped.find((event) => event.id === requestedId) ?? null;
  const gigs = scoped.filter((event) => event.type === "gig" && event.status !== "cancelled" && event.startsAt && Number.isFinite(Date.parse(event.startsAt)));
  const upcoming = gigs
    .filter((event) => event.status !== "completed")
    .filter((event) => {
      const ends = showDayEffectiveEndMs(event);
      return ends != null && ends >= now.getTime();
    })
    .sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!) || a.id.localeCompare(b.id));
  if (upcoming[0]) return upcoming[0];
  const past = [...gigs].sort((a, b) => Date.parse(b.startsAt!) - Date.parse(a.startsAt!) || a.id.localeCompare(b.id));
  return past[0] ?? null;
}

function pipelineStage(venue: VenuePipelineInput, opportunities: readonly VenuePipelineOpportunity[]): VenuePipelineStage {
  const rows = opportunities.filter((row) => row.venueId === venue.id);
  const open = rows.filter((row) => row.stage !== "closed");
  const best = [...open].sort((a, b) =>
    (PIPELINE_RANK[b.stage] ?? 0) - (PIPELINE_RANK[a.stage] ?? 0)
    || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")
  )[0];
  if (best?.stage === "hold") return "hold";
  if (best?.stage === "confirmed") return "booked";
  if (best && (best.stage === "outreach" || best.stage === "conversation" || best.stage === "offer")) return "pitched";
  if (rows.some((row) => row.stage === "closed")) return "re_pitch";
  return "open";
}

/** Noon-UTC calendar dates (re-pitch). Real timestamps use `instantTouchLabel`. */
function touchLabel(value: string | null | undefined, now: Date, empty: string, flagPast = true) {
  const described = describeTaskDueDate(value, now);
  if (!described) return empty;
  if (described.timing === "past" && flagPast) return `${described.label} (overdue)`;
  if (described.timing === "today") return `${described.label} (today)`;
  return described.label;
}

/** Last touch is an instant. Compare the band's calendar day, not the UTC day. */
function instantTouchLabel(value: string | null | undefined, now: Date, empty: string, timeZone?: string | null) {
  const described = describeInstantDay(value, now, timeZone);
  if (!described) return empty;
  if (described.timing === "today") return `${described.label} (today)`;
  return described.label;
}

function sameOpenBand(recordArtistId: string | null | undefined, bandId: string | null | undefined) {
  if (!bandId || recordArtistId == null || recordArtistId === "") return true;
  return recordArtistId === bandId;
}

/** Join saved venues to their latest booking stage. `opportunities === null` means the stage list failed. */
export function venuePipelineRows(
  venues: readonly VenuePipelineInput[],
  opportunities: readonly VenuePipelineOpportunity[] | null,
  now: Date = new Date(),
  artistId?: string | null,
  timeZone?: string | null
): VenuePipelineRow[] {
  const scopedVenues = artistId ? venues.filter((venue) => sameOpenBand(venue.artistId, artistId)) : venues;
  const scopedOpportunities = artistId && opportunities
    ? opportunities.filter((row) => sameOpenBand(row.artistId, artistId))
    : opportunities;
  const rows = scopedVenues.map((venue) => {
    const related = scopedOpportunities?.filter((row) => row.venueId === venue.id) ?? [];
    const latest = related.map((row) => row.updatedAt).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
    const stage = scopedOpportunities ? pipelineStage(venue, scopedOpportunities) : null;
    const place = [venue.city?.trim(), venue.region?.trim()].filter((part): part is string => Boolean(part));
    const cityLine = place.filter((part, index) => place.indexOf(part) === index).join(" · ");
    return {
      id: venue.id,
      name: venue.name,
      cityLine: cityLine || "City not recorded",
      stage,
      stageLabel: stage ? STAGE_LABEL[stage] : null,
      lastTouch: scopedOpportunities ? instantTouchLabel(latest, now, "No booking touch", timeZone) : "Not loaded",
      nextRepitch: touchLabel(venue.nextContactAt, now, "No re-pitch date"),
      doNotContact: venue.doNotContact === true
    };
  });
  rows.sort((a, b) => {
    const aDue = a.nextRepitch.includes("(overdue)") ? 0 : a.nextRepitch === "No re-pitch date" ? 2 : 1;
    const bDue = b.nextRepitch.includes("(overdue)") ? 0 : b.nextRepitch === "No re-pitch date" ? 2 : 1;
    return aDue - bDue || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
  return rows;
}

export function advanceSheetLabel(packet: { status: "draft" | "approved"; stale: boolean } | null, loadError: boolean) {
  if (loadError) return "Advance sheet could not be loaded.";
  if (!packet) return "No advance draft yet. Nothing was sent.";
  if (packet.stale) return "Advance draft is out of date. Nothing was sent.";
  if (packet.status === "approved") return "Advance sheet approved. Nothing was sent.";
  return "Advance draft saved. Nothing was sent.";
}
