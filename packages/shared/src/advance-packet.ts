/**
 * Advance packet: the show's details pulled together from the deal and the
 * show record, for a person to review and share. Built from facts only; a
 * missing fact becomes a question to ask, never a guess. Contacts appear by
 * name and role only. Nothing here contacts anyone.
 */

export const ADVANCE_PACKET_VERSION = 2;

export type AdvancePacketInput = {
  bandName: string;
  zone: string;
  event: {
    title: string;
    startsAt: string | null;
    locationName: string | null;
    address: string | null;
    loadInAt: string | null;
    soundcheckAt: string | null;
    doorsAt: string | null;
    setAt: string | null;
    curfewAt: string | null;
    parkingNotes: string | null;
    productionNotes: string | null;
    hospitalityNotes: string | null;
    guestListNotes: string | null;
    travelNotes: string | null;
    stagePlotUrl: string | null;
    inputListUrl: string | null;
    techRiderUrl: string | null;
    hospitalityRiderUrl: string | null;
  };
  venue: { name: string; city: string } | null;
  deal: {
    currency: string;
    feeMinor: number | null;
    depositMinor: number | null;
    depositDueAt: string | null;
    balanceDueAt: string | null;
    cancellationTerms: string | null;
  } | null;
  /** Names and roles only. */
  contacts: { fullName: string; role: string | null }[];
  setLengthMinutes: number | null;
  standardSetLengthMinutes?: number | null;
  backlineNotes: string | null;
  settlementContact?: string | null;
  merchSplit?: string | null;
  paymentTerms?: string | null;
};

export type AdvancePacketSection = { key: string; title: string; lines: string[] };
export type AdvancePacket = {
  version: number;
  title: string;
  sections: AdvancePacketSection[];
  /** Facts still to confirm, as plain questions. */
  missing: string[];
  venueQuestions: string[];
  text: string;
};

export function formatMinorAmount(minor: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

function dayText(iso: string, zone: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(iso));
}

function timeText(iso: string, zone: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

const clean = (value: string | null | undefined) => (value ?? "").trim();

export function buildAdvancePacket(input: AdvancePacketInput): AdvancePacket {
  const { event, deal, zone } = input;
  const missing: string[] = [];
  const venueQuestions: string[] = [];
  const askVenue = (question: string) => { missing.push(question); venueQuestions.push(question); };
  const venueName = input.venue?.name ?? (clean(event.locationName) || null);

  const show: string[] = [`Band: ${input.bandName}`];
  if (event.startsAt) show.push(`Date: ${dayText(event.startsAt, zone)}`); else missing.push("What is the show date?");
  if (venueName) show.push(`Venue: ${venueName}${input.venue?.city ? `, ${input.venue.city}` : ""}`); else missing.push("Which venue is it?");
  if (clean(event.address)) show.push(`Address: ${clean(event.address)}`); else askVenue("What is the address for load-in?");
  if (input.setLengthMinutes) show.push(`Set length: ${input.setLengthMinutes} minutes`);
  else {
    if (input.standardSetLengthMinutes) show.push(`Usual set length: ${input.standardSetLengthMinutes} minutes`);
    askVenue("How long is our set?");
  }

  const schedule: string[] = [];
  const times: [string | null, string, string][] = [
    [event.loadInAt, "Load-in", "What time is load-in?"],
    [event.soundcheckAt, "Soundcheck", "What time is soundcheck?"],
    [event.doorsAt, "Doors", "What time are doors?"],
    [event.setAt, "Set", "What time do we play?"],
    [event.curfewAt, "Curfew", "Is there a curfew?"]
  ];
  for (const [value, label, question] of times) {
    if (value) schedule.push(`${label}: ${timeText(value, zone)}`); else askVenue(question);
  }
  if (clean(event.parkingNotes)) schedule.push(`Parking: ${clean(event.parkingNotes)}`); else askVenue("Where do we park and unload?");

  const backline: string[] = [];
  if (clean(input.backlineNotes)) backline.push(`Our backline: ${clean(input.backlineNotes)}`);
  if (clean(event.productionNotes)) backline.push(`Production: ${clean(event.productionNotes)}`);
  else askVenue("What sound and backline does the venue provide?");
  for (const [url, label] of [[event.stagePlotUrl, "Stage plot"], [event.inputListUrl, "Input list"], [event.techRiderUrl, "Tech rider"]] as const) {
    if (clean(url)) backline.push(`${label}: ${clean(url)}`);
  }

  const hospitality: string[] = [];
  if (clean(event.hospitalityNotes)) hospitality.push(`Hospitality: ${clean(event.hospitalityNotes)}`);
  else askVenue("What hospitality is available?");
  if (clean(event.hospitalityRiderUrl)) hospitality.push(`Hospitality rider: ${clean(event.hospitalityRiderUrl)}`);
  if (clean(event.guestListNotes)) hospitality.push(`Guest list: ${clean(event.guestListNotes)}`);
  else askVenue("How many guest list spots are available?");
  if (clean(event.travelNotes)) hospitality.push(`Travel: ${clean(event.travelNotes)}`);

  const money: string[] = [];
  if (deal) {
    if (deal.feeMinor !== null) money.push(`Fee: ${formatMinorAmount(deal.feeMinor, deal.currency)}`); else missing.push("What is the agreed fee?");
    if (deal.depositMinor !== null) {
      money.push(`Deposit: ${formatMinorAmount(deal.depositMinor, deal.currency)}${deal.depositDueAt ? `, due ${dayText(deal.depositDueAt, zone)}` : ""}`);
      if (!deal.depositDueAt) missing.push("When is the deposit due?");
    }
    if (deal.feeMinor !== null && deal.depositMinor !== null && deal.feeMinor > deal.depositMinor) {
      money.push(`Balance: ${formatMinorAmount(deal.feeMinor - deal.depositMinor, deal.currency)}${deal.balanceDueAt ? `, due ${dayText(deal.balanceDueAt, zone)}` : ""}`);
    } else if (deal.balanceDueAt) money.push(`Balance due ${dayText(deal.balanceDueAt, zone)}`);
    if (clean(deal.cancellationTerms)) money.push(`Cancellation: ${clean(deal.cancellationTerms)}`);
  } else missing.push("No accepted deal is linked to this show; confirm the fee and payment terms.");

  if (clean(input.paymentTerms)) money.push(`Pay terms: ${clean(input.paymentTerms)}`);
  if (clean(input.merchSplit)) money.push(`Merch split: ${clean(input.merchSplit)}`);
  else missing.push("Review the merch split with the owner.");
  if (clean(input.settlementContact)) money.push(`Settlement contact: ${clean(input.settlementContact)}`);
  else missing.push("Record a settlement contact before show day.");

  const contacts = [...input.contacts]
    .sort((a, b) => clean(a.role).localeCompare(clean(b.role)) || a.fullName.localeCompare(b.fullName))
    .map((contact) => `${clean(contact.role) || "Contact"}: ${contact.fullName}`);
  if (!contacts.length) askVenue("Who is our day-of contact at the venue?");

  const sections: AdvancePacketSection[] = [
    { key: "show", title: "Show", lines: show },
    { key: "schedule", title: "Load-in and schedule", lines: schedule },
    { key: "backline", title: "Backline and production", lines: backline },
    { key: "hospitality", title: "Hospitality and travel", lines: hospitality },
    { key: "money", title: "Money", lines: money },
    { key: "contacts", title: "Contacts by role", lines: contacts }
  ].filter((section) => section.lines.length > 0);

  const title = `Advance: ${event.title}`;
  const text = [
    title,
    ...sections.flatMap((section) => ["", section.title, ...section.lines.map((line) => `- ${line}`)]),
    ...(missing.length ? ["", "Still to confirm", ...missing.map((line) => `- ${line}`)] : [])
  ].join("\n");
  return { version: ADVANCE_PACKET_VERSION, title, sections, missing, venueQuestions, text };
}

export type PaymentReminderKind = "deposit" | "balance";
export type PaymentReminderSpec = { kind: PaymentReminderKind; title: string; dueAt: string };

/** Deposit and balance check-in tasks for a person. Skipped (with a reason) when the date is missing. */
export function paymentReminderSpecs(showTitle: string, zone: string, deal: AdvancePacketInput["deal"]) {
  const specs: PaymentReminderSpec[] = [];
  const skipped: string[] = [];
  if (!deal) return { specs, skipped: ["No accepted deal is linked to this show."] };
  const amount = (minor: number | null) => (minor !== null ? ` ${formatMinorAmount(minor, deal.currency)}` : "");
  if (deal.depositDueAt) {
    specs.push({ kind: "deposit", dueAt: deal.depositDueAt,
      title: `Check the deposit arrived:${amount(deal.depositMinor)} due ${dayText(deal.depositDueAt, zone)} (${showTitle})` });
  } else skipped.push(deal.depositMinor !== null ? "The deposit has no due date." : "No deposit is set.");
  const balance = deal.feeMinor !== null && deal.depositMinor !== null ? deal.feeMinor - deal.depositMinor : deal.feeMinor;
  if (deal.balanceDueAt) {
    specs.push({ kind: "balance", dueAt: deal.balanceDueAt,
      title: `Check the balance arrived:${amount(balance)} due ${dayText(deal.balanceDueAt, zone)} (${showTitle})` });
  } else skipped.push("The balance has no due date.");
  return { specs, skipped };
}
