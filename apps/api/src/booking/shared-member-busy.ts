import { knownIanaTimeZone, travelBufferProblems } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { dateOnly, eventLocalDate } from "../operations/member-unavailability";
import { activeHoldWhere } from "./active-hold-where";

/**
 * Busy dates from the owner's other bands, for the people who play in both.
 *
 * Only bands with the same owner count: a band is a sibling only when an owner
 * of this band is also an owner there. Members, viewers and other accounts'
 * bands are never looked at. Within those bands a member is the same person
 * when the linked login, the email or the name matches; a name match is
 * allowed only because both records sit under that one owner.
 *
 * Nothing about the other band is returned: no titles, band names, member
 * names or what kind of booking it is. Each busy night reads only
 * "Busy (other band)". Offers in the other band never block, so they are left
 * out entirely. Read-only.
 */
export const OTHER_BAND_BUSY_LABEL = "Busy (other band)";
/**
 * One cross-band travel line per candidate date, emitted when a sibling band
 * under the same owner has an adjacent out-of-town show, hold or confirmed
 * booking in a different city. The label never names the sibling band, its
 * venue, title or city.
 */
export const OTHER_BAND_TRAVEL_LABEL = "Travel day (other band out of town)";
/** Always kind "show" so even the type of booking (show, hold or time off) is not revealed; it blocks like a show. */
export type SharedBusy = { kind: "show"; label: typeof OTHER_BAND_BUSY_LABEL; date: string };
export type SharedTravel = { kind: "travel"; label: typeof OTHER_BAND_TRAVEL_LABEL; date: string };
type Db = Partial<Pick<Prisma.TransactionClient, "artistMembership" | "bandMember" | "bandEvent" | "bookingOpportunity" | "memberUnavailability" | "managerSettings">>;

const DAY_MS = 86_400_000;
const keyName = (value: string | null | undefined) => value?.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ") || null;

type SiblingGraph = {
  /** Sibling band ids with at least one shared member. */
  bands: string[];
  /** Other-band member id → that member's band id, for members who are also in this band. */
  shared: Map<string, string>;
};

/**
 * Discover sibling bands (same-owner rule) and the shared-member graph used by
 * every cross-band leak check in this file. Returns empty collections when
 * there is nothing to check, so callers can short-circuit.
 */
async function siblingMemberGraph(db: Db, artistId: string): Promise<SiblingGraph> {
  if (!db.artistMembership || !db.bandMember) return { bands: [], shared: new Map() };
  const owners = await db.artistMembership.findMany({ where: { artistId, role: "owner" }, select: { operatorId: true } });
  if (!owners.length) return { bands: [], shared: new Map() };
  const siblings = await db.artistMembership.findMany({
    where: { operatorId: { in: owners.map((row) => row.operatorId) }, role: "owner", artistId: { not: artistId } },
    select: { artistId: true, role: true }
  });
  const bandIds = new Set(siblings.filter((row) => row.artistId !== artistId && row.role === "owner").map((row) => row.artistId));
  if (!bandIds.size) return { bands: [], shared: new Map() };
  const members = await db.bandMember.findMany({
    where: { artistId: { in: [artistId, ...bandIds] }, active: true },
    select: { id: true, artistId: true, name: true, email: true, linkedOperatorId: true }
  });
  const own = members.filter((member) => member.artistId === artistId);
  const keys = (member: (typeof members)[number]) =>
    [member.linkedOperatorId && `op:${member.linkedOperatorId}`, keyName(member.email) && `em:${keyName(member.email)}`, keyName(member.name) && `nm:${keyName(member.name)}`]
      .filter((key): key is string => Boolean(key));
  const ownByKey = new Map(own.flatMap((member) => keys(member).map((key) => [key, member.name] as const)));
  const shared = new Map<string, string>();
  for (const member of members) {
    if (member.artistId === artistId) continue;
    const match = keys(member).map((key) => ownByKey.get(key)).find(Boolean);
    if (match) shared.set(member.id, member.artistId);
  }
  return { bands: [...new Set(shared.values())], shared };
}

function activeSiblingBookings(bands: string[], zones: ReadonlyMap<string, string>, now: Date): Prisma.BookingOpportunityWhereInput[] {
  return [
    { stage: "confirmed" },
    ...bands.map((artistId) => ({ artistId, ...activeHoldWhere(now, zones.get(artistId)) }))
  ];
}

export async function sharedMemberBusy(db: Db, artistId: string, dates: readonly string[], now = new Date()): Promise<SharedBusy[]> {
  const days = [...new Set(dates)].filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  // Older callers and test doubles without these tables simply get no cross-band check.
  if (!days.length || !db.artistMembership || !db.bandMember || !db.bandEvent || !db.bookingOpportunity || !db.memberUnavailability) return [];
  const { bands, shared } = await siblingMemberGraph(db, artistId);
  if (!bands.length) return [];
  const first = new Date(`${days[0]}T00:00:00Z`);
  const last = new Date(`${days.at(-1)}T00:00:00Z`);
  const settings = db.managerSettings
    ? await db.managerSettings.findMany({ where: { artistId: { in: bands } }, select: { artistId: true, timezone: true } })
    : [];
  const zones = new Map(settings.flatMap((row) => {
    const zone = knownIanaTimeZone(row.timezone);
    return zone ? [[row.artistId, zone] as const] : [];
  }));
  const [shows, bookings, away] = await Promise.all([
    db.bandEvent.findMany({
      where: { artistId: { in: bands }, type: "gig", status: { not: "cancelled" }, startsAt: { gte: new Date(+first - DAY_MS), lt: new Date(+last + 2 * DAY_MS) } },
      select: { artistId: true, startsAt: true, timezone: true }
    }),
    db.bookingOpportunity.findMany({
      where: { artistId: { in: bands }, OR: activeSiblingBookings(bands, zones, now), targetDate: { gte: first, lt: new Date(+last + DAY_MS) } },
      select: { targetDate: true }
    }),
    db.memberUnavailability.findMany({
      where: { bandMemberId: { in: [...shared.keys()] }, startsOn: { lte: last }, endsOn: { gte: first } },
      select: { bandMemberId: true, startsOn: true, endsOn: true }
    })
  ]);
  const wanted = new Set(days);
  const out: SharedBusy[] = [];
  const add = (date: string) => {
    // One generic line per night; nothing about the other band leaves this function.
    if (wanted.has(date) && !out.some((row) => row.date === date)) out.push({ kind: "show", date, label: OTHER_BAND_BUSY_LABEL });
  };
  for (const show of shows) {
    const date = eventLocalDate({ startsAt: show.startsAt, timezone: knownIanaTimeZone(show.timezone) ?? zones.get(show.artistId) ?? null });
    if (date) add(date);
  }
  for (const booking of bookings) {
    if (booking.targetDate) add(dateOnly(booking.targetDate));
  }
  for (const block of away) {
    if (!shared.has(block.bandMemberId)) continue;
    for (const date of days) {
      const day = new Date(`${date}T00:00:00Z`);
      if (block.startsOn <= day && block.endsOn >= day) add(date);
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Cross-band travel-day warnings for the owner's other bands. Only sibling
 * bands with a shared member are checked, the home city and the candidate's
 * city must both be known, and only neighboring shows, holds and confirmed
 * bookings in a different out-of-town city flag the candidate night. The
 * returned list exposes only the candidate date and a generic label: the
 * sibling band's name, venue, title and city never leave this function.
 */
export async function sharedMemberTravelBusy(
  db: Db,
  artistId: string,
  inputs: readonly { date: string; city: string | null }[],
  homeCity: string | null,
  now = new Date()
): Promise<SharedTravel[]> {
  const home = homeCity?.trim();
  if (!home) return [];
  const asked = inputs.filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date));
  if (!asked.length || !db.artistMembership || !db.bandMember || !db.bandEvent || !db.bookingOpportunity) return [];
  const { bands } = await siblingMemberGraph(db, artistId);
  if (!bands.length) return [];
  const days = [...new Set(asked.map((row) => row.date))].sort();
  const first = new Date(`${days[0]}T00:00:00Z`);
  const last = new Date(`${days.at(-1)}T00:00:00Z`);
  const settings = db.managerSettings
    ? await db.managerSettings.findMany({ where: { artistId: { in: bands } }, select: { artistId: true, timezone: true } })
    : [];
  const zones = new Map(settings.flatMap((row) => {
    const zone = knownIanaTimeZone(row.timezone);
    return zone ? [[row.artistId, zone] as const] : [];
  }));
  const [shows, holds] = await Promise.all([
    db.bandEvent.findMany({
      where: { artistId: { in: bands }, type: "gig", status: { not: "cancelled" },
        startsAt: { gte: new Date(+first - 2 * DAY_MS), lt: new Date(+last + 3 * DAY_MS) } },
      select: { artistId: true, startsAt: true, timezone: true, venue: { select: { city: true } } }
    }),
    db.bookingOpportunity.findMany({
      where: { artistId: { in: bands }, OR: activeSiblingBookings(bands, zones, now),
        targetDate: { gte: new Date(+first - DAY_MS), lt: new Date(+last + 2 * DAY_MS) } },
      select: { targetDate: true, venue: { select: { city: true } } }
    })
  ]);
  type Neighbor = { date: string; city: string | null };
  const neighbors: Neighbor[] = [
    ...shows.flatMap((show) => {
      const date = eventLocalDate({ startsAt: show.startsAt, timezone: knownIanaTimeZone(show.timezone) ?? zones.get(show.artistId) ?? null });
      return date ? [{ date, city: show.venue?.city ?? null }] : [];
    }),
    ...holds.filter((row) => row.targetDate).map((row) => ({ date: dateOnly(row.targetDate!), city: row.venue?.city ?? null }))
  ];
  const seen = new Set<string>();
  const out: SharedTravel[] = [];
  for (const row of asked) {
    if (seen.has(row.date)) continue;
    if (travelBufferProblems({ date: row.date, city: row.city }, neighbors, home).length) {
      seen.add(row.date);
      out.push({ kind: "travel", date: row.date, label: OTHER_BAND_TRAVEL_LABEL });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
