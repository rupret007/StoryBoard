import type { Prisma } from "../generated/prisma/client";
import { dateOnly, eventLocalDate } from "../operations/member-unavailability";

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
/** Always kind "show" so even the type of booking (show, hold or time off) is not revealed; it blocks like a show. */
export type SharedBusy = { kind: "show"; label: typeof OTHER_BAND_BUSY_LABEL; date: string };
type Db = Partial<Pick<Prisma.TransactionClient, "artistMembership" | "bandMember" | "bandEvent" | "bookingOpportunity" | "memberUnavailability" | "managerSettings">>;

const DAY_MS = 86_400_000;
const keyName = (value: string | null | undefined) => value?.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ") || null;

export async function sharedMemberBusy(db: Db, artistId: string, dates: readonly string[]): Promise<SharedBusy[]> {
  const days = [...new Set(dates)].filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  // Older callers and test doubles without these tables simply get no cross-band check.
  if (!days.length || !db.artistMembership || !db.bandMember || !db.bandEvent || !db.bookingOpportunity || !db.memberUnavailability) return [];
  const owners = await db.artistMembership.findMany({ where: { artistId, role: "owner" }, select: { operatorId: true } });
  if (!owners.length) return [];
  const siblings = await db.artistMembership.findMany({
    where: { operatorId: { in: owners.map((row) => row.operatorId) }, role: "owner", artistId: { not: artistId } },
    select: { artistId: true, role: true }
  });
  const bandIds = new Set(siblings.filter((row) => row.artistId !== artistId && row.role === "owner").map((row) => row.artistId));
  if (!bandIds.size) return [];
  const members = await db.bandMember.findMany({
    where: { artistId: { in: [artistId, ...bandIds] }, active: true },
    select: { id: true, artistId: true, name: true, email: true, linkedOperatorId: true }
  });
  const own = members.filter((member) => member.artistId === artistId);
  const keys = (member: (typeof members)[number]) =>
    [member.linkedOperatorId && `op:${member.linkedOperatorId}`, keyName(member.email) && `em:${keyName(member.email)}`, keyName(member.name) && `nm:${keyName(member.name)}`]
      .filter((key): key is string => Boolean(key));
  const ownByKey = new Map(own.flatMap((member) => keys(member).map((key) => [key, member.name] as const)));
  // Other-band member id -> that member's band, for members who are the same person as one of ours.
  const shared = new Map<string, string>();
  for (const member of members) {
    if (member.artistId === artistId) continue;
    const match = keys(member).map((key) => ownByKey.get(key)).find(Boolean);
    if (match) shared.set(member.id, member.artistId);
  }
  const bands = [...new Set(shared.values())];
  if (!bands.length) return [];
  const first = new Date(`${days[0]}T00:00:00Z`);
  const last = new Date(`${days.at(-1)}T00:00:00Z`);
  const settings = db.managerSettings
    ? await db.managerSettings.findMany({ where: { artistId: { in: bands } }, select: { artistId: true, timezone: true } })
    : [];
  const zones = new Map(settings.map((row) => [row.artistId, row.timezone?.trim() || "America/Chicago"]));
  const [shows, bookings, away] = await Promise.all([
    db.bandEvent.findMany({
      where: { artistId: { in: bands }, type: "gig", status: { not: "cancelled" }, startsAt: { gte: new Date(+first - DAY_MS), lt: new Date(+last + 2 * DAY_MS) } },
      select: { artistId: true, startsAt: true, timezone: true }
    }),
    db.bookingOpportunity.findMany({
      where: { artistId: { in: bands }, stage: { in: ["hold", "confirmed"] }, targetDate: { gte: first, lt: new Date(+last + DAY_MS) } },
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
    const date = eventLocalDate({ startsAt: show.startsAt, timezone: show.timezone?.trim() || zones.get(show.artistId) || "America/Chicago" });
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
