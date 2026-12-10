import { authoredBody, dropTakenBackClaims } from "./booking-agent-replies";
import { MONEY_MINOR_MAX, parseCurrencyToMinor } from "./money";

export type OfferQuestion =
  | "guarantee" | "door_split" | "door_costs" | "ticket_price" | "capacity" | "draw"
  | "bonus" | "merch_split" | "currency" | "date" | "hold" | "schedule" | "terms";

export type OfferDoor = {
  bandShareBasisPoints: number | null;
  ticketPriceMinor: number | null;
  houseCostsMinor: number | null;
  /** True for a named split with no expenses or deductions mentioned. */
  assumedGross: boolean;
};

export type OfferTerms = {
  kind: "guarantee" | "door_split" | "guarantee_vs_door" | "guarantee_plus_door" | "guarantee_plus_bonus" | "unclear";
  currency: string | null;
  guaranteeMinor: number | null;
  door: OfferDoor | null;
  bonus: { amountMinor: number | null; trigger: number | "sellout" | null } | null;
  merch: { venuePercent: number | null } | null;
  secondHold: boolean;
  noGuarantee: boolean;
  unclear: OfferQuestion | null;
};

type ReadInput = {
  text?: string | null;
  conditions?: string | null;
  recordedFeeMinor?: number | null;
  recordedCurrency?: string | null;
  indicatedOffer?: boolean;
  /** Stored analysis alone can be a ticket or bonus figure when the reply excerpt is incomplete. */
  reviewedFee?: boolean;
};

const MONEY_PREFIX = String.raw`(?:\b(?:USD|CAD|AUD|NZD|EUR|GBP)\s*\$?\s*|(?:US|CA|AU|NZ|C|A)?\$\s*|[€£]\s*)`;
const MONEY = new RegExp(`${MONEY_PREFIX}((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?)(?![\\d.,]\\d|\\d|[kKmM]\\b)`, "gi");
const DOOR = /\b(?:door\s*(?:deal|split|money|receipts|take)|(?:split|of)\s+(?:the\s+)?(?:gross\s+|net\s+)?door|%\s+door\b|ticket\s+(?:sales|revenue|split))\b/i;
const PERCENT = String.raw`(\d{1,3}(?:\.\d{1,2})?)\s*%`;
const DOOR_SHARE = new RegExp(`\\b${PERCENT}\\s*(?:share\\s+)?(?:of\\s+)?(?:the\\s+)?(?:gross\\s+|net\\s+)?(?:door|ticket\\s+(?:sales|revenue))(?!\\w)`, "gi");
const PERCENT_AFTER_COSTS = new RegExp(String.raw`\b${PERCENT}\s+(?:after|less|minus)\s+(?:costs?|expenses?|deductions?)`, "i");
const DOOR_REVERSE = new RegExp(`\\b(?:door|ticket)\\s+(?:split|share)\\s*[:=]?\\s*${PERCENT}`, "gi");
const MERCH = /\b(?:merch(?:andise)?\s*(?:split|cut|commission)|(?:\d{1,3}(?:\.\d{1,2})?\s*%|\d{1,3}\s*\/\s*\d{1,3})\s*(?:cut\s+)?(?:of\s+)?(?:the\s+)?merch(?:andise)?|merch(?:andise)?\s*[:=]\s*\d|(?:no|zero)\s+merch\s+cut)\b/i;
const BONUS = /\bbonus(?:es)?\b/i;
const VERSUS = /\b(?:vs\.?|versus|whichever\s+(?:is\s+)?(?:higher|greater|more))\b/i;
const PLUS = /\bplus\b|\+/i;
const DEDUCTIONS = /\b(?:after\s+(?:(?:the|any|all)\s+)?(?:costs?|expenses?|deductions?|fees?|paying|sound|production|staff)|after\s+[$€£]|net\s+(?:door|(?:ticket\s+)?sales|receipts)|(?:costs?|expenses?|deductions?|fees?)\s+(?:off\s+the\s+top|deducted|come\s+out)|less\s+(?:house|sound|production|staff|costs?|fees?|expenses?)|(?:minus|less)\s+[$€£])\b/i;
const HOLD = /\b(?:second|2nd|backup|back[- ]?up)\s+hold\b|\bhold\s*(?:#\s*)?2\b/i;
const NEGATIVE_GUARANTEE = /\b(?:no\s+(?:(?:flat|minimum|cash)\s+)?guarantee|without\s+(?:a\s+)?guarantee|(?:can't|cannot|won't|don't|do not)\s+(?:do|pay|offer|have|guarantee))\b/i;
const UNSAFE_FLAT = /\b(?:up\s+to|at\s+most|between|depending\s+on|subject\s+to|approximately|around|roughly|instead|actually|correction|not\s+an\s+offer|at\s+least)\b|\bper\s+(?:hour|set|person|head|ticket|member)\b|\/(?:hr|hour|set)\b/i;
const FLAT_WORDS = /\b(?:guarantee(?:d)?|flat(?:\s+fee)?|for\s+the\s+night|(?:we\s+)?(?:can|could)\s+(?:do|offer|pay)|we(?:'ll|\s+will)\s+(?:pay|offer|do)|(?:the|our)\s+(?:offer|fee|budget)\s+is)\b/i;
const UNKNOWN_REVENUE = /\b(?:bar\s+(?:sales|take|split|tab|revenue|minimum|receipts)|drink\s+(?:sales|tickets|revenue)|(?:of|on)\s+(?:the\s+)?bar\b|%\s*(?:of\s+)?(?:the\s+)?bar\b|tips?\s+only|donations?\s+only)\b/i;
const TICKET_BEFORE = /\b(?:tickets?|admission|cover(?:\s+charge)?|entry|ticket\s+price)\s*(?:(?:is|are|at|price|costs?|will\s+be|priced\s+at)\s*)?[:=]?\s*$/i;
const TICKET_AFTER = /^\s*(?:tickets?\b|admission\b|cover\b|entry\b|at\s+the\s+door\b|a\s+ticket\b|per\s+(?:person|head|ticket)\b)/i;
const COST_BEFORE = /\b(?:costs?|deductions?|expenses?|house\s+fee|sound\s+fee)\s*(?:(?:is|are|of|at)\s*)?[:=]?\s*$/i;
const COST_AFTER = /^\s*(?:in\s+|for\s+)?(?:(?:house|production|sound|staff(?:ing)?)\s+)?(?:costs?|expenses?|deductions?)\b|^\s*(?:for\s+)?(?:sound|production|staffing|house\s+fees?)\b/i;
const DEPOSIT = /\b(?:deposit|advance)\s*(?:(?:is|of|at)\s*)?[:=]?\s*$/i;
const DEPOSIT_AFTER = /^\s*(?:deposit|advance)\b/i;
const BONUS_BEFORE = /\bbonuses?\s*(?:(?:is|of|at)\s*)?[:=]?\s*$|\bbonus\s*$/i;
const BONUS_AFTER = /^\s*(?:sell[- ]?out\s+)?bonus\b/i;

type MoneyRole = "ticket" | "cost" | "deposit" | "bonus" | "pay";
type MoneyMention = { amountMinor: number; currency: string; role: MoneyRole };

function currencyOf(token: string, recorded: string | null | undefined) {
  const explicit = /^(USD|CAD|AUD|NZD|EUR|GBP)\b/i.exec(token)?.[1]?.toUpperCase();
  if (explicit) return explicit;
  if (/^C(?:A)?\$/i.test(token)) return "CAD";
  if (/^A(?:U)?\$/i.test(token)) return "AUD";
  if (/^NZ\$/i.test(token)) return "NZD";
  if (/^US\$/i.test(token)) return "USD";
  if (token.startsWith("€")) return "EUR";
  if (token.startsWith("£")) return "GBP";
  return recorded?.toUpperCase() || "USD";
}

function moneyRole(before: string, after: string): MoneyRole {
  if (TICKET_BEFORE.test(before) || TICKET_AFTER.test(after)) return "ticket";
  if (BONUS_BEFORE.test(before) || BONUS_AFTER.test(after)) return "bonus";
  if (DEPOSIT.test(before) || DEPOSIT_AFTER.test(after)) return "deposit";
  if (COST_BEFORE.test(before) || COST_AFTER.test(after)) return "cost";
  return "pay";
}

function mentions(text: string, currency: string | null | undefined): MoneyMention[] {
  return [...text.matchAll(MONEY)].flatMap((match) => {
    const amount = parseCurrencyToMinor(match[1]!.replaceAll(",", ""));
    if (!amount.ok || amount.amountMinor === null) return [];
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 40);
    return [{ amountMinor: amount.amountMinor, currency: currencyOf(match[0], currency), role: moneyRole(before, after) }];
  });
}

const single = (values: readonly number[]) => new Set(values).size === 1 ? values[0]! : null;
const validAmount = (amount: number | null | undefined): amount is number => Number.isSafeInteger(amount) && amount! >= 0 && amount! <= MONEY_MINOR_MAX;

function doorShare(text: string) {
  const named = [...text.matchAll(DOOR_SHARE), ...text.matchAll(DOOR_REVERSE)];
  const shares = named.flatMap((match) => {
    const percent = Number(match[1]);
    if (percent > 100) return [];
    const before = text.slice(Math.max(0, match.index - 36), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 22);
    const venueShare = /\b(?:we|(?:the\s+)?(?:house|venue))\s+(?:would\s+)?(?:takes?|keeps?|gets?|retains?|receives?)\s*$/i.test(before)
      || /^\s+(?:for|to)\s+(?:us|the\s+(?:house|venue))\b/i.test(after);
    return [Math.round((venueShare ? 100 - percent : percent) * 100)];
  });
  if (shares.length) return single(shares);
  const afterCosts = PERCENT_AFTER_COSTS.exec(text);
  if (afterCosts && DOOR.test(text) && Number(afterCosts[1]) <= 100) return Math.round(Number(afterCosts[1]) * 100);
  const inYourFavor = /\b(\d{1,3})\s*\/\s*(\d{1,3})\s+(?:door\s+split\s+)?(?:in\s+your\s+favor|your\s+way)\b/i.exec(text);
  if (inYourFavor && Number(inYourFavor[1]) + Number(inYourFavor[2]) === 100) return Number(inYourFavor[1]) * 100;
  if (/\byou\s+(?:keep|get|take)\s+(?:all|the\s+entirety)\s+of\s+the\s+door\b/i.test(text)) return 10000;
  if (/\b(?:you\s+keep|you\s+get|you\s+take)\s+the\s+(?:entire\s+)?door\b/i.test(text)) return 10000;
  if (/\b50\s*\/\s*50\s+(?:door\s+split|split\s+of\s+the\s+door)\b/i.test(text)) return 5000;
  return null;
}

function merchCut(text: string) {
  if (/\b(?:no|zero)\s+merch\s+cut\b/i.test(text)) return 0;
  const matches = text.matchAll(new RegExp(`\\b${PERCENT}\\s*(?:of\\s+)?(?:the\\s+)?merch(?:andise)?\\b`, "gi"));
  const percents = [...matches].flatMap((match) => {
    const percent = Number(match[1]);
    if (percent > 100) return [];
    const before = text.slice(Math.max(0, match.index - 34), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 25);
    if (/\b(?:you|the\s+band)\s+(?:keeps?|takes?|gets?|receives?)\s*$/i.test(before) || /^\s+(?:for|to)\s+(?:you|the\s+band)\b/i.test(after)) return [100 - percent];
    if (/\b(?:we|(?:the\s+)?(?:house|venue))\s+(?:keeps?|takes?|gets?|charges?|receives?)\s*$/i.test(before) ||
      /^\s+(?:for|to)\s+(?:us|the\s+(?:house|venue))\b/i.test(after)) return [percent];
    return [];
  });
  return single(percents);
}

function bonusTrigger(text: string): NonNullable<OfferTerms["bonus"]>["trigger"] {
  if (/\b(?:sell(?:s)?\s*out|sold\s*out|sell[- ]?out)\b/i.test(text)) return "sellout";
  const threshold = /\b(?:if\s+(?:you\s+(?:sell|move)|(?:we|it)\s+(?:sell|sells)|we\s+hit)?\s*|at\s+|for\s+|when\s+(?:we\s+sell\s+)?)(\d{1,5})\s*(?:\+|or\s+more\s+)?\s+(?:paid\s+)?(?:tickets?|admissions?)\b/i.exec(text)?.[1];
  return threshold && Number(threshold) > 0 ? Number(threshold) : null;
}

function ownWords(value: string | null | undefined) {
  // Gmail snippets can flatten a quoted thread into one line.
  const own = authoredBody(value ?? "").split(/\s+(?:On\s+.{1,220}\s+wrote:|(?:-{2,}\s*)?Original Message|Begin forwarded message)\s*/i)[0] ?? "";
  return dropTakenBackClaims(own).normalize("NFKC").replace(/[‘’]/g, "'").trim();
}

function moneyConflict(text: string) {
  return UNSAFE_FLAT.test(text) ||
    /[$€£]\s*\d[\d,.]*\s*(?:[–—-]|\bto\b)\s*[$€£]?\s*\d|[$€£]\s*\d[\d,]*\.\d{3,}\b|[$€£]\s*\d[\d,.]*[km]\b/i.test(text);
}

/** Read a small, literal subset of saved offer terms. Unknown structures remain reviewable. */
export function readOfferTerms(input: ReadInput): OfferTerms | null {
  const reply = ownWords(input.text);
  const conditions = ownWords(input.conditions);
  const text = conditions && !reply.toLowerCase().includes(conditions.toLowerCase()) ? `${reply}\n${conditions}`.trim() : reply;
  const allMoney = mentions(text, input.recordedCurrency);
  const currencies = [...new Set(allMoney.map((entry) => entry.currency))];
  const amounts = (role: MoneyRole) => allMoney.filter((entry) => entry.role === role).map((entry) => entry.amountMinor);
  const isDoor = DOOR.test(text) || [...text.matchAll(DOOR_SHARE)].length > 0;
  const isBonus = BONUS.test(text);
  const isMerch = MERCH.test(text);
  const looksFlat = FLAT_WORDS.test(text) && (allMoney.length > 0 || new RegExp(MONEY_PREFIX, "i").test(text))
    && !/\b(?:can|could|would)\s+you\s+(?:do|take|accept)\b/i.test(text);
  if (!input.indicatedOffer && !looksFlat && !isDoor && !isBonus && !isMerch && !PERCENT_AFTER_COSTS.test(text) && !UNKNOWN_REVENUE.test(text)) return null;

  const currency = currencies.length === 1 ? currencies[0]! : currencies.length === 0
    ? input.recordedCurrency?.toUpperCase() || null : null;
  const merch = isMerch ? { venuePercent: merchCut(text) } : null;
  const noGuarantee = NEGATIVE_GUARANTEE.test(text);
  const base: OfferTerms = {
    kind: "unclear", currency, guaranteeMinor: null, door: null, bonus: null, merch,
    secondHold: HOLD.test(text), noGuarantee, unclear: null
  };
  if (currencies.length > 1 || (input.recordedCurrency && currency && currency !== input.recordedCurrency.toUpperCase())) {
    return { ...base, unclear: "currency" };
  }
  if ((!isDoor && PERCENT_AFTER_COSTS.test(text)) || UNKNOWN_REVENUE.test(text) || moneyConflict(text) || /\b(?:not\s+confirmed\s+on\s+(?:pay|money)|won't\s+commit)\b/i.test(text)) {
    return { ...base, unclear: "terms" };
  }
  const cash = amounts("pay");
  const recorded = validAmount(input.recordedFeeMinor) ? input.recordedFeeMinor : null;
  const canUseRecorded = input.reviewedFee !== false && !isDoor && !isBonus && !isMerch && allMoney.length === 0 && !/[$€£%]/.test(text) && !/[$€£%]/.test(input.text ?? "");
  const conditionalAt = text.search(/\b(?:if|unless|provided\s+that)\b/i);
  const bonusAt = text.search(BONUS);
  const conditional = conditionalAt >= 0;
  const conditionalPay = conditional && (!isBonus || conditionalAt < bonusAt);
  const rejectedPay = /\b(?:your|you\s+(?:quoted|asked\s+for|wanted))\s+[$€£]|\b(?:too\s+high|out\s+of\s+(?:our|the)\s+budget)\b/i.test(text);
  const guaranteeMinor = noGuarantee || rejectedPay || conditionalPay ? null
    : cash.length ? single(cash)
    : canUseRecorded ? recorded : null;
  if (cash.length > 1 && guaranteeMinor === null && !noGuarantee) return { ...base, unclear: "terms" };
  if (!isDoor && !isBonus && cash.length && recorded !== null && single(cash) !== recorded) return { ...base, unclear: "terms" };

  if (isDoor && isBonus) return { ...base, unclear: "terms" };
  if (isDoor) {
    const afterCosts = DEDUCTIONS.test(text);
    const costs = amounts("cost");
    const door: OfferDoor = {
      bandShareBasisPoints: doorShare(text),
      ticketPriceMinor: single(amounts("ticket")),
      houseCostsMinor: costs.length ? single(costs) : afterCosts ? null : 0,
      assumedGross: !afterCosts && !costs.length && !/\b(?:gross\s+door|before\s+(?:costs|expenses|deductions)|no\s+deductions)\b/i.test(text)
    };
    if (conditional || (noGuarantee && cash.length)) return { ...base, unclear: "terms" };
    if (VERSUS.test(text)) return { ...base, kind: "guarantee_vs_door", guaranteeMinor, door };
    if (PLUS.test(text)) return { ...base, kind: "guarantee_plus_door", guaranteeMinor, door };
    if (cash.length) return { ...base, unclear: "terms" };
    return { ...base, kind: "door_split", door };
  }
  if (isBonus) {
    const bonus = { amountMinor: single(amounts("bonus")), trigger: bonusTrigger(text) };
    return { ...base, kind: "guarantee_plus_bonus", guaranteeMinor, bonus };
  }
  if (guaranteeMinor !== null && currency) return { ...base, kind: "guarantee", guaranteeMinor };
  return { ...base, unclear: isMerch && merch?.venuePercent === null ? "merch_split" : "guarantee" };
}
