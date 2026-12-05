import type { Prisma } from "../generated/prisma/client";
import { dateOnly, eventLocalDate } from "../operations/member-unavailability";

/**
 * Busy dates from the owner's other bands, for the people who play in both.
 * A member counts as shared when the same person is in both bands: the same
 * linked login, the same email, or the same name. Only bands the same people
 * run are looked at, so another account's bands never show up. Read-only.
 */
export type SharedBusy = { kind: "show" | "hold" | "offer" | "time_off"; label: string; date: string };
type Db = Partial<Pick<Prisma.TransactionClient, "artistMembership" | "bandMember" | "bandEvent" | "bookingOpportunity" | "memberUnavailability" | "managerSettings">>;

const DAY_MS = 86_400_000;
const keyName = (value: string | null | undefined) => value?.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ") || null;

export async function sharedMemberBusy(db: Db, artistId: string, dates: readonly string[]): Promise<SharedBusy[]> {
  const days = [...new Set(dates)].filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  // Older callers and test doubles without these tables simply get no cross-band check.
  if (!days.length || !db.artistMembership || !db.bandMember || !db.bandEvent || !db.bookingOpportunity || !db.memberUnavailability) return [];
  const runners = await db.artistMembership.findMany({ where: { artistId }, select: { operatorId: true } });
  if (!runners.length) return [];
  const siblings = await db.artistMembership.findMany({
    where: { operatorId: { in: runners.map((row) => row.operatorId) }, artistId: { not: artistId } },
    select: { artistId: true, artist: { select: { name: true } } }
  });
  const bandNames = new Map(siblings.filter((row) => row.artistId !== artistId).map((row) => [row.artistId, row.artist?.name ?? "the other band"]));
  if (!bandNames.size) return [];
  const members = await db.bandMember.findMany({
    where: { artistId: { in: [artistId, ...bandNames.keys()] }, active: true },
    select: { id: true, artistId: true, name: true, email: true, linkedOperatorId: true }
  });
  const own = members.filter((member) => member.artistId === artistId);
  const keys = (member: (typeof members)[number]) =>
    [member.linkedOperatorId && `op:${member.linkedOperatorId}`, keyName(member.email) && `em:${keyName(member.email)}`, keyName(member.name) && `nm:${keyName(member.name)}`]
      .filter((key): key is string => Boolean(key));
  const ownByKey = new Map(own.flatMap((member) => keys(member).map((key) => [key, member.name] as const)));
  // Other-band member id -> this band's name for the same person.
  const shared = new Map<string, { name: string; artistId: string }>();
  for (const member of members) {
    if (member.artistId === artistId) continue;
    const match = keys(member).map((key) => ownByKey.get(key)).find(Boolean);
    if (match) shared.set(member.id, { name: match, artistId: member.artistId });
  }
  const bands = [...new Set([...shared.values()].map((row) => row.artistId))];
  if (!bands.length) return [];
  const peopleIn = (band: string) => [...new Set([...shared.values()].filter((row) => row.artistId === band).map((row) => row.name))].sort();
  const who = (band: string) => {
    const names = peopleIn(band);
    return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "A shared member";
  };
  const first = new Date(`${days[0]}T00:00:00Z`);
  const last = new Date(`${days.at(-1)}T00:00:00Z`);
  const settings = db.managerSettings
    ? await db.managerSettings.findMany({ where: { artistId: { in: bands } }, select: { artistId: true, timezone: true } })
    : [];
  const zones = new Map(settings.map((row) => [row.artistId, row.timezone?.trim() || "America/Chicago"]));
  const [shows, bookings, away] = await Promise.all([
    db.bandEvent.findMany({
      where: { artistId: { in: bands }, type: "gig", status: { not: "cancelled" }, startsAt: { gte: new Date(+first - DAY_MS), lt: new Date(+last + 2 * DAY_MS) } },
      select: { artistId: true, title: true, startsAt: true, timezone: true }
    }),
    db.bookingOpportunity.findMany({
      where: { artistId: { in: bands }, stage: { in: ["hold", "offer", "confirmed"] }, targetDate: { gte: first, lt: new Date(+last + DAY_MS) } },
      select: { artistId: true, title: true, stage: true, targetDate: true }
    }),
    db.memberUnavailability.findMany({
      where: { bandMemberId: { in: [...shared.keys()] }, startsOn: { lte: last }, endsOn: { gte: first } },
      select: { bandMemberId: true, startsOn: true, endsOn: true }
    })
  ]);
  const wanted = new Set(days);
  const out: SharedBusy[] = [];
  for (const show of shows) {
    const date = eventLocalDate({ startsAt: show.startsAt, timezone: show.timezone?.trim() || zones.get(show.artistId) || "America/Chicago" });
    if (date && wanted.has(date)) out.push({ kind: "show", date, label: `${who(show.artistId)} ${peopleIn(show.artistId).length > 1 ? "have" : "has"} a ${bandNames.get(show.artistId)} show: ${show.title}` });
  }
  for (const booking of bookings) {
    const date = booking.targetDate && dateOnly(booking.targetDate);
    if (!date || !wanted.has(date)) continue;
    const kind = booking.stage === "offer" ? "offer" as const : booking.stage === "hold" ? "hold" as const : "show" as const;
    const word = booking.stage === "confirmed" ? "a booked" : booking.stage === "hold" ? "a hold for a" : "an offer for a";
    out.push({ kind, date, label: `${who(booking.artistId)} ${peopleIn(booking.artistId).length > 1 ? "have" : "has"} ${word} ${bandNames.get(booking.artistId)} show: ${booking.title}` });
  }
  for (const block of away) {
    const person = shared.get(block.bandMemberId);
    if (!person) continue;
    for (const date of days) {
      const day = new Date(`${date}T00:00:00Z`);
      if (block.startsOn <= day && block.endsOn >= day) out.push({ kind: "time_off", date, label: `${person.name} away (${bandNames.get(person.artistId)} calendar)` });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}
