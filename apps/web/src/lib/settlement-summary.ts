import { SETTLEMENT_DEAL_TYPE_LABELS, type SettlementDealType } from "@storyboard/shared";
import { formatBandLocalDate } from "@/lib/band-local-time";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const TOKEN = /\b(?:sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+\S{8,})/i;
const PHONE = /(?:\+?\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{10,}\b/;

export type SettlementSummaryInput = {
  event?: { title?: string | null | undefined; startsAt?: string | null | undefined; timezone?: string | null | undefined } | null;
  currency?: string | null;
  terms?: {
    type?: string | null | undefined;
    guaranteeMinor?: number | null | undefined;
    bonusMinor?: number | null | undefined;
    doorGrossMinor?: number | null | undefined;
    doorCostsMinor?: number | null | undefined;
    doorSplitBasisPoints?: number | null | undefined;
  } | null;
  expenseMinor?: number | null;
  netMinor?: number | null;
  splits?: readonly { name?: string | null | undefined; basisPoints?: number | null | undefined; amountMinor?: number | null | undefined }[] | null;
};

function leaks(value: string) {
  return EMAIL.test(value) || TOKEN.test(value) || PHONE.test(value);
}

function isAsciiControl(code: number) {
  return code <= 31 || code === 127;
}

function collapseControls(value: string) {
  let collapsed = "";
  let inControl = false;
  for (const char of value) {
    if (isAsciiControl(char.charCodeAt(0))) {
      inControl = true;
      continue;
    }
    if (inControl) {
      collapsed += " ";
      inControl = false;
    }
    collapsed += char;
  }
  return collapsed.replace(/ {2,}/g, " ").trim();
}

function stripControls(value: string) {
  let packed = "";
  for (const char of value) {
    if (!isAsciiControl(char.charCodeAt(0))) packed += char;
  }
  return packed.trim();
}

function safeText(value: string | null | undefined) {
  if (typeof value !== "string") return null;
  let controlled = false;
  for (const char of value) {
    if (isAsciiControl(char.charCodeAt(0))) {
      controlled = true;
      break;
    }
  }
  const collapsed = controlled ? collapseControls(value) : value.trim();
  const packed = controlled ? stripControls(value) : collapsed;
  if (!collapsed || leaks(collapsed) || leaks(packed)) return null;
  return collapsed;
}

function money(minor: number, currency: string) {
  const code = /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : "USD";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
  } catch {
    const sign = minor < 0 ? "-" : "";
    return `${sign}${code} ${(Math.abs(minor) / 100).toFixed(2)}`;
  }
}

function percent(basisPoints: number) {
  const value = basisPoints / 100;
  if (!Number.isFinite(value)) return null;
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(2).replace(/0$/, "").replace(/\.0$/, "");
}

function dealLabel(type: string | null | undefined) {
  if (!type || !(type in SETTLEMENT_DEAL_TYPE_LABELS)) return null;
  return SETTLEMENT_DEAL_TYPE_LABELS[type as SettlementDealType];
}

/** Plain-text payout for a band group text. Recorded sheet fields only. Nothing is sent. */
export function formatSettlementSummary(sheet: SettlementSummaryInput) {
  const currency = sheet.currency ?? "USD";
  const lines: string[] = [];
  const title = safeText(sheet.event?.title);
  if (title) lines.push(title);
  const startsAt = sheet.event?.startsAt;
  if (startsAt && Number.isFinite(Date.parse(startsAt))) {
    const date = formatBandLocalDate(startsAt, sheet.event?.timezone);
    if (date !== "Date unavailable") lines.push(date);
  }
  const deal = dealLabel(sheet.terms?.type);
  if (deal) lines.push(`Deal: ${deal}`);
  const amount = (label: string, minor: number | null | undefined) => {
    if (typeof minor !== "number" || !Number.isFinite(minor)) return;
    lines.push(`${label}: ${money(minor, currency)}`);
  };
  amount("Guarantee", sheet.terms?.guaranteeMinor);
  amount("Bonus", sheet.terms?.bonusMinor);
  amount("Door", sheet.terms?.doorGrossMinor);
  amount("Door costs", sheet.terms?.doorCostsMinor);
  if (typeof sheet.terms?.doorSplitBasisPoints === "number") {
    const share = percent(sheet.terms.doorSplitBasisPoints);
    if (share) lines.push(`Door share: ${share}%`);
  }
  amount("Expenses", sheet.expenseMinor);
  amount("Net", sheet.netMinor);
  for (const split of sheet.splits ?? []) {
    const name = safeText(split.name) ?? (typeof split.amountMinor === "number" || typeof split.basisPoints === "number" ? "Member" : null);
    const share = typeof split.basisPoints === "number" ? percent(split.basisPoints) : null;
    const paid = typeof split.amountMinor === "number" && Number.isFinite(split.amountMinor) ? money(split.amountMinor, currency) : null;
    if (!name || (name === "Member" && !share && !paid)) continue;
    const who = share ? `${name} · ${share}%` : name;
    lines.push(paid ? `${who}: ${paid}` : who);
  }
  return lines.filter((line) => !EMAIL.test(line) && !TOKEN.test(line) && !PHONE.test(line)).join("\n");
}
