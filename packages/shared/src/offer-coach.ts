import { WEEKDAY_NAMES } from "./band-rules";
import { MONEY_MINOR_MAX } from "./money";
import { OFFER_TIMEZONE_UNCERTAIN } from "./offer-calendar";
import { offerNet, offerNetMoney, type OfferNetInput } from "./offer-net";
import type { OfferQuestion, OfferTerms } from "./offer-coach-terms";
import { settlementDealGross } from "./settlement-sheet";
import type { CounterOffers } from "./counter-offer";
import type { ShowForecast } from "./show-forecast";
import type { OfferMove } from "./next-move";
import type { UnsettledShowsHint } from "./post-show-settle";

type MoneyRange = { lowMinor: number; highMinor: number };
type AttendanceRange = { low: number; high: number };
export type OfferHistory = {
  scope: "venue" | "region";
  source: "settlements" | "deals";
  grossMinors: readonly number[];
};

export type OfferEvaluationInput = {
  terms: OfferTerms | null;
  floor?: { amountMinor: number; currency: string; approved: boolean } | null;
  capacity?: number | null;
  typicalDraw?: number | null;
  pastAttendance?: readonly number[];
  /** One-way drive time from the band's base. */
  driveMinutes?: number | null;
  maxDriveMinutes?: number | null;
  preferredNights?: readonly number[];
  /** Projected non-travel band expenses, once house deductions are accounted for. */
  expensesMinor?: number | null;
  recordedTravelMinor?: number | null;
  pastTravelMinor?: number | null;
  pastTravelOn?: string | null;
  members?: OfferNetInput["members"];
  history?: OfferHistory | null;
  date?: string | null;
  /** The show clock had no timezone, so its calendar night may be a day off. */
  timezoneUncertain?: boolean;
  merchCutPercent?: number | null;
  conflicts?: readonly { kind: "show" | "hold" | "offer" | "time_off" | "travel"; label: string }[];
};

export type OfferNextStep =
  | { kind: "accept" }
  | { kind: "clarify"; question: OfferQuestion }
  | { kind: "counter"; amountMinor: number | null };

export type OfferEvaluation = {
  verdict: "strong" | "fair" | "below_floor" | "unclear";
  currency: string | null;
  dealKind: OfferTerms["kind"];
  date: string | null;
  reasons: string[];
  assumptions: string[];
  /** Band pay before band expenses. A named minimum can be shown separately from unknown upside. */
  payout: MoneyRange | null;
  takeHome: MoneyRange | null;
  minimumTakeHomeMinor: number | null;
  members: (MoneyRange & { name: string })[];
  history: (Omit<OfferHistory, "grossMinors"> & {
    count: number;
    medianMinor: number;
    position: "above" | "below" | "around" | "unknown";
  }) | null;
  risks: string[];
  nextStep: OfferNextStep;
};

export type OfferCheckSource = "campaign" | "deal" | "agent";

export type OfferCheckView = {
  id: string;
  source: OfferCheckSource;
  evaluation: OfferEvaluation;
  version: string;
  draftBlocked: string | null;
  draftWaiting: boolean;
  /** Internal read-only show forecast (SHOW_FORECAST_POLICY). Never part of a draft. */
  forecast?: ShowForecast | null;
  /** Safe, target and stretch counters. Only the chosen amount ever reaches a draft. */
  counters?: CounterOffers | null;
  title?: string;
  opportunityId?: string | null;
  /** The shared next move (next_move_v1). Every screen that names this offer's next step reads this. */
  move?: OfferMove;
  /** Past shows still waiting to be settled, so the forecast can ask for them. Internal; never in a draft. */
  forecastSettle?: UnsettledShowsHint | null;
};

export const OFFER_QUESTIONS: Record<OfferQuestion, string> = {
  guarantee: "Is there a guaranteed payment for the band?",
  door_split: "What share of ticket sales would go to the band?",
  door_costs: "What would come out of ticket sales before the split?",
  ticket_price: "What will tickets cost?",
  capacity: "How many paid tickets can the room sell?",
  draw: "How many paid tickets do similar shows there usually sell?",
  bonus: "Could you confirm the bonus amount and what triggers it?",
  merch_split: "How would the merch split work for the band?",
  currency: "Could you confirm the payment amount and currency?",
  date: "Which date are you offering the band?",
  hold: "When will you know if the date is available to us?",
  schedule: "Is there any flexibility on the date or set time?",
  terms: "Could you confirm how you’d work out the band’s pay?"
};

const missingReason: Record<OfferQuestion, string> = {
  guarantee: "The guaranteed fee is unclear.",
  door_split: "The band’s share of the door is unclear.",
  door_costs: "Deductions before the split are unclear.",
  ticket_price: "The ticket price is missing or unclear.",
  capacity: "The room’s capacity is missing.",
  draw: "There’s no saved draw estimate for this room.",
  bonus: "The bonus amount or trigger is unclear.",
  merch_split: "The venue’s share of merch is unclear.",
  currency: "The offer currency is unclear.",
  date: "The venue still needs to confirm the date.",
  hold: "The date is still on hold.",
  schedule: "The schedule needs a closer look.",
  terms: "The payout terms are unclear."
};

function nonNegative(value: number | null | undefined): value is number {
  return Number.isSafeInteger(value) && value! >= 0 && value! <= MONEY_MINOR_MAX;
}

function currentDate(day: string | null | undefined) {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day ? date : null;
}

function expectedAttendance(input: OfferEvaluationInput, assumptions: string[]): AttendanceRange | null {
  const { capacity } = input;
  if (!nonNegative(capacity) || capacity === 0) return null;
  const past = (input.pastAttendance ?? []).filter(nonNegative);
  const typical = past.length === 1 ? past[0] : input.typicalDraw;
  if (past.length < 2 && !nonNegative(typical)) return null;

  const low = Math.min(capacity, past.length >= 2 ? Math.min(...past) : Math.floor(typical! * 0.75));
  const high = Math.min(capacity, past.length >= 2 ? Math.max(...past) : Math.ceil(typical! * 1.25));
  const source = past.length >= 2 ? `attendance at ${past.length} past shows here`
    : past.length === 1 ? "attendance at the last show here, ±25%"
    : "the band’s saved typical draw, ±25%";
  const paid = low === high ? String(low) : `${low}–${high}`;
  assumptions.push(`Assumes ${paid} paid tickets based on ${source}, capped at the room’s ${capacity} capacity.`);
  return { low, high };
}

function payoutFor(terms: OfferTerms, input: OfferEvaluationInput, assumptions: string[]):
  | { range: MoneyRange; missing: null }
  | { range: null; missing: OfferQuestion } {
  const fail = (missing: OfferQuestion) => ({ range: null, missing }) as const;
  if (terms.unclear) return fail(terms.unclear);
  if (terms.kind === "unclear") return fail("terms");
  const guarantee = terms.guaranteeMinor;
  if (terms.kind !== "door_split" && !nonNegative(guarantee)) return fail("guarantee");
  if (terms.kind === "guarantee") {
    return { range: { lowMinor: guarantee!, highMinor: guarantee! }, missing: null };
  }
  if (terms.kind === "guarantee_plus_bonus") {
    const bonus = terms.bonus;
    if (!bonus || !nonNegative(bonus.amountMinor) || bonus.trigger === null) return fail("bonus");
    const attendance = expectedAttendance(input, assumptions);
    const threshold = bonus.trigger === "sellout" ? input.capacity : bonus.trigger;
    if (!attendance || !threshold) return fail(input.capacity ? "draw" : "capacity");
    assumptions.push(`The ${offerNetMoney(bonus.amountMinor, terms.currency ?? "USD")} bonus starts at ${threshold} paid tickets.`);
    const lowMinor = guarantee! + (attendance.low >= threshold ? bonus.amountMinor : 0);
    const highMinor = guarantee! + (attendance.high >= threshold ? bonus.amountMinor : 0);
    return nonNegative(highMinor) ? { range: { lowMinor, highMinor }, missing: null } : fail("terms");
  }

  const door = terms.door;
  if (!door || !nonNegative(door.bandShareBasisPoints) || door.bandShareBasisPoints > 10000) return fail("door_split");
  if (!nonNegative(door.houseCostsMinor)) return fail("door_costs");
  if (!nonNegative(door.ticketPriceMinor)) return fail("ticket_price");
  const attendance = expectedAttendance(input, assumptions);
  if (!attendance) return fail(input.capacity ? "draw" : "capacity");
  const money = (minor: number) => offerNetMoney(minor, terms.currency ?? "USD");
  const doorBase = door.assumedGross ? "assumes no house deductions"
    : door.houseCostsMinor === 0 ? "before house deductions"
    : `after ${money(door.houseCostsMinor)} in house deductions`;
  assumptions.push(`${money(door.ticketPriceMinor)} a ticket × ${door.bandShareBasisPoints / 100}% to the band, ${doorBase}.`);
  const gross = (paid: number) => settlementDealGross({
    type: terms.kind as "door_split" | "guarantee_vs_door" | "guarantee_plus_door",
    guaranteeMinor: guarantee,
    doorGrossMinor: paid * door.ticketPriceMinor!,
    doorCostsMinor: door.houseCostsMinor,
    doorSplitBasisPoints: door.bandShareBasisPoints
  });
  if (!nonNegative(attendance.high * door.ticketPriceMinor)) return fail("terms");
  const low = gross(attendance.low);
  const high = gross(attendance.high);
  return low.ok && high.ok ? { range: { lowMinor: low.dealGrossMinor, highMinor: high.dealGrossMinor }, missing: null } : fail("terms");
}

function comparePay(history: OfferHistory | null | undefined, payout: MoneyRange | null): OfferEvaluation["history"] {
  if (!history) return null;
  const amounts = history.grossMinors.filter(nonNegative).sort((a, b) => a - b);
  if (!amounts.length) return null;
  const medianMinor = Math.round((amounts[Math.floor((amounts.length - 1) / 2)]! + amounts[Math.floor(amounts.length / 2)]!) / 2);
  const position = !payout ? "unknown" : payout.lowMinor > medianMinor ? "above" : payout.highMinor < medianMinor ? "below" : "around";
  return { scope: history.scope, source: history.source, count: amounts.length, medianMinor, position };
}

/** Performance pay less estimated band expenses and travel, split by the band's saved member shares. */
export function offerTakeHome(input: OfferEvaluationInput, currency: string, feeMinor: number | null) {
  const expensesMinor = nonNegative(input.expensesMinor) ? input.expensesMinor : null;
  return offerNet({
    feeMinor: feeMinor === null ? null : feeMinor - (expensesMinor ?? 0),
    currency,
    floorMinor: null,
    floorCurrency: currency,
    pastTravelMinor: nonNegative(input.recordedTravelMinor) ? input.recordedTravelMinor
      : nonNegative(input.pastTravelMinor) ? input.pastTravelMinor : null,
    pastTravelOn: input.pastTravelOn ?? null,
    driveMinutes: nonNegative(input.driveMinutes) && input.driveMinutes <= 2880 ? input.driveMinutes : null,
    members: input.members ?? []
  });
}

/** Evaluate the saved offer without network calls, a clock, or booking/approval writes. */
export function evaluateOffer(input: OfferEvaluationInput): OfferEvaluation {
  const terms = input.terms;
  const day = currentDate(input.date);
  const reasons: string[] = [];
  const assumptions: string[] = [];
  const risks: string[] = [];
  const currency = terms?.currency?.toUpperCase() ?? null;
  const money = (minor: number) => offerNetMoney(minor, currency ?? "USD");
  const estimate = terms ? payoutFor(terms, input, assumptions) : { range: null, missing: "terms" as const };
  const payout = currency ? estimate.range : null;
  const expensesMinor = nonNegative(input.expensesMinor) ? input.expensesMinor : null;
  const guarantee = nonNegative(terms?.guaranteeMinor) ? terms!.guaranteeMinor : null;
  const netFor = (feeMinor: number | null) => offerTakeHome(input, currency ?? "USD", feeMinor);
  const low = netFor(payout?.lowMinor ?? (currency ? guarantee : null));
  const high = payout && payout.highMinor !== payout.lowMinor ? netFor(payout.highMinor) : low;
  const takeHome = payout ? { lowMinor: low.netMinor!, highMinor: high.netMinor! } : null;
  const minimumTakeHomeMinor = !payout && currency && guarantee !== null ? low.netMinor : null;
  const members = takeHome || minimumTakeHomeMinor !== null ? low.members.map((row, index) => ({
    name: row.name,
    lowMinor: Math.min(row.amountMinor, high.members[index]!.amountMinor),
    highMinor: Math.max(row.amountMinor, high.members[index]!.amountMinor)
  })) : [];
  const history = currency ? comparePay(input.history, payout) : null;

  if (estimate.missing) reasons.push(missingReason[estimate.missing]);
  if (!currency && !estimate.missing) reasons.push(missingReason.currency);
  if (takeHome || minimumTakeHomeMinor !== null) {
    assumptions.push(nonNegative(input.recordedTravelMinor) ? `Includes ${money(input.recordedTravelMinor)} in travel recorded for this show.`
      : low.travelMinor === null ? "Travel cost is unknown." : `${low.travelReason}.`);
    assumptions.push(expensesMinor === null ? "Other band expenses are unknown." : `Includes ${money(expensesMinor)} in estimated band expenses besides travel.`);
  }
  if (members.length) {
    const lineup = input.members ?? [];
    const configured = lineup.reduce((sum, member) => sum + (member.basisPoints ?? 0), 0);
    const unset = lineup.some((member) => member.basisPoints === null);
    if (configured > 10000 || (!unset && configured !== 10000)) {
      assumptions.push("Uses equal member shares because the saved splits do not add up.");
    } else if (unset) {
      assumptions.push("Members without a saved split share the remaining pay equally.");
    }
  }
  if (terms?.kind === "door_split" || terms?.noGuarantee || guarantee === 0) risks.push("No guaranteed performance fee.");
  if (terms?.secondHold) risks.push("Second hold. The first hold has priority.");
  if (input.conflicts?.length) {
    const labels = [...new Set(input.conflicts.map(({ label }) => label))];
    risks.push(`Calendar: ${labels.slice(0, 3).join(", ")}${labels.length > 3 ? ` and ${labels.length - 3} more` : ""}.`);
  }
  const weekday = input.timezoneUncertain ? undefined : day?.getUTCDay();
  const weeknight = weekday !== undefined && weekday <= 4;
  const drive = input.driveMinutes ?? 0;
  const overDriveLimit = input.maxDriveMinutes != null && drive > input.maxDriveMinutes;
  const longWeeknightDrive = weeknight && drive > (input.maxDriveMinutes ?? 90);
  if (input.timezoneUncertain) assumptions.push(OFFER_TIMEZONE_UNCERTAIN);
  if (longWeeknightDrive) risks.push(`${drive} minutes each way on a weeknight.`);
  else if (overDriveLimit) risks.push(`${drive} minutes each way, above the band’s ${input.maxDriveMinutes}-minute limit.`);
  const outsidePreferredNights = weekday !== undefined && Boolean(input.preferredNights?.length) && !input.preferredNights?.includes(weekday);
  if (outsidePreferredNights) risks.push(`${WEEKDAY_NAMES[weekday]} is outside the band’s preferred nights.`);

  const cut = terms?.merch?.venuePercent;
  const merchLimit = input.merchCutPercent;
  const merchNeedsReview = Boolean(terms?.merch && (cut == null || (merchLimit != null && cut > merchLimit)));
  if (terms?.merch) {
    risks.push(cut == null ? "Merch split is unclear and left out of the estimate."
      : `Venue takes ${cut}% of merch${merchLimit != null && cut > merchLimit ? `, above the band’s ${merchLimit}% limit` : ""}. Merch is left out of the estimate.`);
  }
  const floor = input.floor;
  const floorMinor = floor && nonNegative(floor.amountMinor) && floor.currency.toUpperCase() === currency ? floor.amountMinor : null;
  if (!floor || !nonNegative(floor.amountMinor)) reasons.push("Set a fee floor in Band rules to judge this offer.");
  else if (currency && floorMinor === null) reasons.push(`Your fee floor is in ${floor.currency.toUpperCase()}.`);
  else if (floorMinor !== null && !floor.approved) risks.push("Ask the owner to approve the saved fee floor.");
  if (history?.position === "below") reasons.push("Projected pay is below what the band typically earned on comparable dates.");

  let verdict: OfferEvaluation["verdict"] = "unclear";
  if (takeHome && floorMinor !== null) {
    const floorText = money(floorMinor);
    const recordedCosts = (low.travelMinor ?? 0) + (expensesMinor ?? 0);
    if (takeHome.highMinor < floorMinor) {
      verdict = "below_floor";
      reasons.push(`The estimate falls below the ${floorText} fee floor.`);
      if (recordedCosts > 0) reasons.push(`Aim for at least ${money(floorMinor + recordedCosts)} in performance pay to cover the estimated costs.`);
    } else if (takeHome.lowMinor < floorMinor) {
      reasons.push(`The estimate could fall below the ${floorText} fee floor.`);
    } else if (low.travelMinor === null) {
      reasons.push(`Check travel cost before counting on the ${floorText} fee floor.`);
    } else {
      verdict = takeHome.lowMinor > floorMinor && takeHome.lowMinor >= Math.ceil(floorMinor * 1.2) && history?.position !== "below" ? "strong" : "fair";
      reasons.push(verdict === "strong" ? `The low estimate clears the ${floorText} fee floor by at least 20%.`
        : `The low estimate meets the ${floorText} fee floor after recorded costs.`);
    }
  }

  const scheduleConflict = input.conflicts?.some(({ kind, label }) => kind !== "offer" || label.endsWith("(Booked)") || label.endsWith("(confirmed)"));
  const question = estimate.missing ?? (!currency ? "currency" : null)
    ?? (terms?.secondHold ? "hold" : null) ?? (!day ? "date" : null)
    ?? (scheduleConflict || overDriveLimit || longWeeknightDrive || outsidePreferredNights ? "schedule" : null) ?? (merchNeedsReview ? "merch_split" : null);
  let nextStep: OfferNextStep;
  if (question) nextStep = { kind: "clarify", question };
  else if (verdict === "below_floor") {
    // Quote the saved floor only when it improves the fee and estimated costs would leave it intact.
    const knownCost = (low.travelMinor ?? 0) + (expensesMinor ?? 0);
    const amountMinor = !knownCost && low.travelMinor !== null && floor?.approved && floorMinor !== null && floorMinor > (guarantee ?? 0) ? floorMinor : null;
    nextStep = { kind: "counter", amountMinor };
  } else if (terms?.kind === "door_split" || (guarantee !== null && floorMinor !== null && low.travelMinor !== null &&
    guarantee - low.travelMinor - (expensesMinor ?? 0) < floorMinor && terms?.kind !== "guarantee")) {
    nextStep = { kind: "clarify", question: "guarantee" };
  } else if ((verdict === "fair" || verdict === "strong") && floor?.approved && !terms?.door?.assumedGross) {
    nextStep = { kind: "accept" };
  } else {
    nextStep = { kind: "clarify", question: terms?.door?.assumedGross ? "door_costs" : "terms" };
  }

  return { verdict, currency, dealKind: terms?.kind ?? "unclear", date: day?.toISOString().slice(0, 10) ?? null, reasons, assumptions, payout, takeHome, minimumTakeHomeMinor, members, history, risks, nextStep };
}
