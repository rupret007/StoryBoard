import { NotFoundException } from "@nestjs/common";
import { buildAdvancePacket, isValidIanaTimeZone, type AdvancePacketInput, type AdvanceReplyValues } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { DealStatus } from "../generated/prisma/enums";

const contactSelect = { id: true, fullName: true, role: true, artistId: true, email: true } as const;
const iso = (date: Date | null) => date?.toISOString() ?? null;

/** Facts for one show, this band only. */
export async function readAdvancePacketFacts(db: Prisma.TransactionClient, artistId: string, eventId: string) {
  const event = await db.bandEvent.findFirst({
    where: { id: eventId, artistId },
    select: {
      id: true, type: true, title: true, status: true, updatedAt: true, opportunityId: true, timezone: true, startsAt: true, locationName: true, address: true,
      loadInAt: true, soundcheckAt: true, doorsAt: true, setAt: true, curfewAt: true,
      parkingNotes: true, productionNotes: true, hospitalityNotes: true, guestListNotes: true, travelNotes: true,
      stagePlotUrl: true, inputListUrl: true, techRiderUrl: true, hospitalityRiderUrl: true,
      guaranteeMinor: true, depositMinor: true, depositDueAt: true, balanceDueAt: true, cancellationTerms: true, currency: true,
      venue: { where: { artistId }, select: { id: true, name: true, city: true, addressLine: true, doNotContact: true,
        primaryContact: { where: { artistId }, select: contactSelect } } },
      contact: { where: { artistId }, select: contactSelect },
      artist: { select: { name: true } }
    }
  });
  if (!event) throw new NotFoundException("Show not found");
  const [deal, settings, rules, venueContacts] = await Promise.all([
    db.dealOffer.findFirst({
      where: { artistId, eventId, status: DealStatus.accepted },
      orderBy: [{ acceptedAt: "desc" }, { id: "asc" }],
      select: {
        id: true, currency: true, offerAmountMinor: true, depositMinor: true, depositDueAt: true, balanceDueAt: true,
        cancellationTerms: true, buyerEmail: true, terms: true, contact: { where: { artistId }, select: contactSelect }
      }
    }),
    db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } }),
    db.bandBookingRules.findUnique({ where: { artistId }, select: { setLengthMinutes: true, backlineNotes: true } }),
    event.venue
      ? db.contact.findMany({ where: { artistId, venueId: event.venue.id }, select: contactSelect, orderBy: { id: "asc" }, take: 20 })
      : Promise.resolve([])
  ]);
  const zone = event.timezone && isValidIanaTimeZone(event.timezone) ? event.timezone
    : settings?.timezone && isValidIanaTimeZone(settings.timezone) ? settings.timezone : "UTC";
  const contacts = new Map<string, { fullName: string; role: string | null }>();
  for (const contact of [...venueContacts, event.venue?.primaryContact, event.contact, deal?.contact]) {
    if (contact && contact.artistId === artistId) contacts.set(contact.id, { fullName: contact.fullName, role: contact.role });
  }
  const hasEventTerms = event.guaranteeMinor !== null || event.depositMinor !== null || event.depositDueAt !== null || event.balanceDueAt !== null;
  const terms: AdvancePacketInput["deal"] = deal
    ? { currency: deal.currency, feeMinor: deal.offerAmountMinor, depositMinor: deal.depositMinor, depositDueAt: iso(deal.depositDueAt), balanceDueAt: iso(deal.balanceDueAt), cancellationTerms: deal.cancellationTerms }
    : hasEventTerms
      ? { currency: event.currency, feeMinor: event.guaranteeMinor, depositMinor: event.depositMinor, depositDueAt: iso(event.depositDueAt), balanceDueAt: iso(event.balanceDueAt), cancellationTerms: event.cancellationTerms }
      : null;
  const setLength = /(?:^|\n)Set length:[ \t]*([1-9]\d{0,3}) minutes[ \t]*(?=$|\n)/i.exec(event.productionNotes ?? "")?.[1];
  const productionNotes = event.productionNotes?.split(/\r?\n/).filter((line) => !/^Set length: \d+ minutes$/i.test(line.trim())).join("\n").trim();
  const settlementContact = [...contacts.values()].find(({ role }) => /\bsettlements?\b/i.test(role ?? ""))?.fullName;
  const merchSplit = /^Merch split:[ \t]*([^\n]+)$/im.exec(deal?.terms ?? "")?.[1]?.trim();
  const paymentTerms = /^Payment terms:[ \t]*([^\n]+)$/im.exec(deal?.terms ?? "")?.[1]?.trim();
  const input: AdvancePacketInput = {
    bandName: event.artist.name,
    zone,
    event: {
      title: event.title, startsAt: iso(event.startsAt), locationName: event.locationName, address: event.address?.trim() || event.venue?.addressLine || null,
      loadInAt: iso(event.loadInAt), soundcheckAt: iso(event.soundcheckAt), doorsAt: iso(event.doorsAt), setAt: iso(event.setAt), curfewAt: iso(event.curfewAt),
      parkingNotes: event.parkingNotes, productionNotes: productionNotes || null, hospitalityNotes: event.hospitalityNotes,
      guestListNotes: event.guestListNotes, travelNotes: event.travelNotes, stagePlotUrl: event.stagePlotUrl,
      inputListUrl: event.inputListUrl, techRiderUrl: event.techRiderUrl, hospitalityRiderUrl: event.hospitalityRiderUrl
    },
    venue: event.venue ? { name: event.venue.name, city: event.venue.city } : null,
    deal: terms,
    contacts: [...contacts.values()],
    setLengthMinutes: setLength ? Number(setLength) : null,
    standardSetLengthMinutes: rules?.setLengthMinutes ?? null,
    backlineNotes: rules?.backlineNotes ?? null,
    settlementContact: settlementContact ?? null, merchSplit: merchSplit ?? null, paymentTerms: paymentTerms ?? null
  };
  const recordedFields: AdvanceReplyValues = Object.fromEntries(Object.entries({
    loadInAt: iso(event.loadInAt), soundcheckAt: iso(event.soundcheckAt), doorsAt: iso(event.doorsAt), setAt: iso(event.setAt), curfewAt: iso(event.curfewAt),
    address: input.event.address, parkingNotes: event.parkingNotes, hospitalityNotes: event.hospitalityNotes, guestListNotes: event.guestListNotes,
    backline: productionNotes?.replace(/^Venue backline:\s*/i, ""), setLength
  }).filter(([, value]) => value));
  const bookingContacts = venueContacts.filter(({ role, email }) => email && /\b(?:booking|booker|talent buyer)\b/i.test(role ?? ""));
  const recipient = [deal?.buyerEmail, deal?.contact?.email, event.contact?.email, event.venue?.primaryContact?.email,
    bookingContacts.length === 1 ? bookingContacts[0]?.email : null].find((email) => email?.trim());
  return { event, deal, zone, input, recordedFields, recipient, fresh: buildAdvancePacket(input) };
}
