/**
 * Offer net math: what an offer leaves after travel, each member's share of
 * that, and how it compares with the band's fee floor, plus a counter figure
 * when it falls short. Pure and deterministic; every number says where it
 * came from. A suggestion only. A counter is still a pending approval.
 */

/** Drive cost used when no past travel cost is recorded: 60 mph at 70 cents a mile, so 70 cents a minute each way. */
export const OFFER_TRAVEL_CENTS_PER_DRIVE_MINUTE = 70;
/** Counters are rounded up to this many minor units (25 in the offer's currency) so they read like an ask. */
export const OFFER_COUNTER_ROUND_MINOR = 2500;
/** Expense categories that count as travel when looking at a past show. */
export const OFFER_TRAVEL_CATEGORY = /travel|gas|fuel|mileage|toll/i;

export type OfferTravelSource = "past_show" | "drive_estimate" | "unknown";

export type OfferNetInput = {
  feeMinor: number | null;
  currency: string;
  /** The band's fee floor in the rules' currency, or null when not set. */
  floorMinor: number | null;
  floorCurrency: string;
  /** Travel spent at the last show here, in the offer's currency, if recorded. */
  pastTravelMinor: number | null;
  /** YYYY-MM-DD of that show. */
  pastTravelOn: string | null;
  /** One-way drive from the band's base. */
  driveMinutes: number | null;
  /** Active members and their split in basis points (10000 = all). Null splits share what is left equally. */
  members: readonly { name: string; basisPoints: number | null }[];
};

export type OfferNetMember = { name: string; basisPoints: number; amountMinor: number };

export type OfferNet = {
  /** Null when the offer has no fee yet. */
  netMinor: number | null;
  travelMinor: number | null;
  travelSource: OfferTravelSource;
  travelReason: string;
  members: OfferNetMember[];
  /** Net minus floor; null when either is unknown or currencies differ. */
  vsFloorMinor: number | null;
  status: "above_floor" | "below_floor" | "no_floor" | "no_fee";
  counterFeeMinor: number | null;
  counterReason: string | null;
  summary: string;
  inputs: OfferNetInput;
};

export function offerNetMoney(amountMinor: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);
  } catch {
    return `${currency} ${(amountMinor / 100).toFixed(2)}`;
  }
}

function travel(input: OfferNetInput): Pick<OfferNet, "travelMinor" | "travelSource" | "travelReason"> {
  const money = (value: number) => offerNetMoney(value, input.currency);
  if (input.pastTravelMinor !== null && input.pastTravelMinor >= 0) {
    return {
      travelMinor: input.pastTravelMinor, travelSource: "past_show",
      travelReason: `Travel ${money(input.pastTravelMinor)}, what you spent at your last show here${input.pastTravelOn ? ` on ${input.pastTravelOn}` : ""}`
    };
  }
  if (input.driveMinutes !== null && input.driveMinutes >= 0 && input.currency.toUpperCase() === "USD") {
    const minor = input.driveMinutes * 2 * OFFER_TRAVEL_CENTS_PER_DRIVE_MINUTE;
    return {
      travelMinor: minor, travelSource: "drive_estimate",
      travelReason: `Travel about ${money(minor)}: ${input.driveMinutes} min each way at about 70 cents a minute (60 mph, 70 cents a mile)`
    };
  }
  return { travelMinor: null, travelSource: "unknown", travelReason: "Travel not known: no past travel cost here and no drive time recorded" };
}

/**
 * Each active member's share of net. Members without a split share what is
 * left equally. If the recorded splits do not add up, everyone shares equally.
 * Leftover basis points and cents go to the first member who takes them.
 */
function shares(netMinor: number, members: OfferNetInput["members"]): OfferNetMember[] {
  if (!members.length) return [];
  const set = members.reduce((sum, member) => sum + (member.basisPoints ?? 0), 0);
  const unset = members.filter((member) => member.basisPoints === null).length;
  const valid = set <= 10000 && (unset > 0 || set === 10000);
  const takesRest = (index: number) => !valid || members[index]!.basisPoints === null;
  const pool = valid ? 10000 - set : 10000;
  const count = valid ? unset : members.length;
  const each = count ? Math.floor(pool / count) : 0;
  const bps = members.map((member, index) => (takesRest(index) ? each : (member.basisPoints as number)));
  const first = members.findIndex((_, index) => takesRest(index));
  if (first >= 0) bps[first]! += pool - each * count;
  const rows = members.map((member, index) => ({ name: member.name, basisPoints: bps[index]!, amountMinor: Math.floor((netMinor * bps[index]!) / 10000) }));
  const leftover = netMinor - rows.reduce((sum, row) => sum + row.amountMinor, 0);
  if (leftover) rows[0]!.amountMinor += leftover;
  return rows;
}

const roundUp = (value: number) => Math.ceil(value / OFFER_COUNTER_ROUND_MINOR) * OFFER_COUNTER_ROUND_MINOR;

export function offerNet(input: OfferNetInput): OfferNet {
  const money = (value: number) => offerNetMoney(value, input.currency);
  const trip = travel(input);
  const base = { ...trip, inputs: { ...input, members: input.members.map((member) => ({ ...member })) } };
  if (input.feeMinor === null) {
    return { ...base, netMinor: null, members: [], vsFloorMinor: null, status: "no_fee", counterFeeMinor: null, counterReason: null, summary: "No fee in this offer yet." };
  }
  const netMinor = input.feeMinor - (trip.travelMinor ?? 0);
  const members = shares(netMinor, input.members);
  const netText = `${money(input.feeMinor)} fee${trip.travelMinor !== null ? ` minus ${money(trip.travelMinor)} travel` : " (travel not known)"} leaves ${money(netMinor)}`;
  const perMember = members.length ? `; about ${money(Math.min(...members.map((row) => row.amountMinor)))} for the smallest share of ${members.length} member${members.length === 1 ? "" : "s"}` : "";
  const sameCurrency = input.floorMinor !== null && input.floorCurrency.toUpperCase() === input.currency.toUpperCase();
  if (!sameCurrency) {
    const why = input.floorMinor === null ? "No fee floor set" : `Your floor is in ${input.floorCurrency}, so it is not compared`;
    return { ...base, netMinor, members, vsFloorMinor: null, status: "no_floor", counterFeeMinor: null, counterReason: null, summary: `${netText}${perMember}. ${why}.` };
  }
  const floor = input.floorMinor as number;
  const vsFloorMinor = netMinor - floor;
  if (vsFloorMinor >= 0) {
    return {
      ...base, netMinor, members, vsFloorMinor, status: "above_floor", counterFeeMinor: null, counterReason: null,
      summary: `${netText}${perMember}. That is ${money(vsFloorMinor)} over your floor of ${money(floor)}.`
    };
  }
  const counterFeeMinor = roundUp(floor + (trip.travelMinor ?? 0));
  const counterReason = trip.travelMinor !== null
    ? `Counter at ${money(counterFeeMinor)}: your floor of ${money(floor)} plus ${money(trip.travelMinor)} travel, rounded up to the next 25.`
    : `Counter at ${money(counterFeeMinor)}: your floor of ${money(floor)}, rounded up to the next 25. Travel is not known, so add it if there is any.`;
  return {
    ...base, netMinor, members, vsFloorMinor, status: "below_floor", counterFeeMinor, counterReason,
    summary: `${netText}${perMember}. That is ${money(-vsFloorMinor)} under your floor of ${money(floor)}.`
  };
}
