import { formatMinorAmount } from "./advance-packet";
import { moneyDay, type ShowMoneySummary } from "./show-money";
import { settlementDealGross, type SettlementDealType } from "./settlement-sheet";

/**
 * Invoice and deposit-request drafts for a booked show. A draft is text a
 * person copies or prints. It carries no links and nothing here sends, charges
 * or asks a payment provider for anything.
 */
export const SHOW_INVOICE_KINDS = ["invoice", "deposit_request"] as const;
export type ShowInvoiceKind = (typeof SHOW_INVOICE_KINDS)[number];

export const SHOW_INVOICE_NOTICE = "Draft only. StoryBoard does not send invoices, charge cards or create payment links.";

export type ShowInvoiceParty = {
  name: string | null;
  organization: string | null;
  email: string | null;
  address: string | null;
};

export type ShowInvoiceDraft = {
  draft: true;
  kind: ShowInvoiceKind;
  /** A suggested reference only; nothing is numbered or stored. */
  number: string;
  issuedOn: string;
  currency: string;
  payee: { name: string };
  billTo: ShowInvoiceParty;
  show: { title: string; date: string | null; venue: string | null };
  lineItems: { label: string; amountMinor: number }[];
  totalMinor: number | null;
  depositMinor: number | null;
  depositDueOn: string | null;
  depositReceivedMinor: number;
  /** Deposit counted as collected because its task is done, with no receipt recorded. */
  depositCheckedOffMinor: number;
  balanceMinor: number | null;
  balanceDueOn: string | null;
  missing: string[];
  email: { subject: string; body: string };
  notice: typeof SHOW_INVOICE_NOTICE;
};

type Person = { name?: string | null; email?: string | null } | null | undefined;

export type ShowInvoiceInput = {
  kind: ShowInvoiceKind;
  eventId: string;
  bandName: string;
  show: { title: string; startsAt: Date | null };
  venue: { name: string; address?: string | null; primaryContact?: Person } | null;
  contact: Person;
  buyer: Person;
  terms: {
    dealType: SettlementDealType | null;
    guaranteeMinor: number | null;
    bonusMinor: number | null;
    doorGrossMinor: number | null;
    doorSplitBasisPoints: number | null;
  };
  summary: ShowMoneySummary;
};

const clean = (value: string | null | undefined) => value?.replace(/\s+/g, " ").trim() || null;

function billTo(input: ShowInvoiceInput): ShowInvoiceParty {
  const people = [input.buyer, input.contact, input.venue?.primaryContact];
  const first = (key: "name" | "email") => people.map((person) => clean(person?.[key])).find(Boolean) ?? null;
  return {
    name: first("name"),
    organization: clean(input.venue?.name),
    email: first("email"),
    address: clean(input.venue?.address)
  };
}

function dealLines(input: ShowInvoiceInput): { label: string; amountMinor: number }[] {
  const { summary, terms } = input;
  if (summary.dealGrossMinor == null) return [];
  const total = [{ label: "Performance fee", amountMinor: summary.dealGrossMinor }];
  if (summary.basis === "settled") return [{ label: "Performance fee (per settlement)", amountMinor: summary.dealGrossMinor }];
  if (!terms.dealType) return total;
  const result = settlementDealGross({ type: terms.dealType, ...terms, doorCostsMinor: null });
  if (!result.ok) return total;
  const guarantee = { label: "Performance guarantee", amountMinor: terms.guaranteeMinor ?? 0 };
  const door = { label: "Door share (estimate)", amountMinor: result.doorShareMinor };
  const lines = terms.dealType === "guarantee" ? [guarantee]
    : terms.dealType === "door_split" ? [door]
      : terms.dealType === "guarantee_plus_door" ? [guarantee, door]
        : [result.versusPaid === "door" ? door : guarantee];
  if (terms.bonusMinor) lines.push({ label: "Bonus", amountMinor: terms.bonusMinor });
  return lines;
}

export function showInvoiceEmailText(draft: Omit<ShowInvoiceDraft, "email">): { subject: string; body: string } {
  const money = (minor: number) => formatMinorAmount(minor, draft.currency);
  const label = draft.kind === "deposit_request" ? "Deposit request" : "Invoice";
  const when = draft.show.date ? ` (${draft.show.date})` : "";
  const due = (on: string | null) => (on ? `, due ${on}` : "");
  const lines = [
    `Hi ${draft.billTo.name ?? "there"},`,
    "",
    `Here is the ${label.toLowerCase()} for ${draft.show.title}${when}${draft.show.venue ? ` at ${draft.show.venue}` : ""}.`,
    "",
    `Reference: ${draft.number}`,
    ...draft.lineItems.map((item) => `${item.label}: ${item.amountMinor < 0 ? "-" : ""}${money(Math.abs(item.amountMinor))}`)
  ];
  if (draft.kind === "deposit_request") {
    if (draft.totalMinor != null) lines.push(`Deposit requested: ${money(draft.totalMinor)}${due(draft.depositDueOn)}`);
  } else {
    if (draft.depositMinor != null && draft.depositMinor > draft.depositReceivedMinor + draft.depositCheckedOffMinor) {
      lines.push(`Deposit: ${money(draft.depositMinor)}${due(draft.depositDueOn)}`);
    }
    if (draft.balanceMinor != null) lines.push(`Balance due: ${money(draft.balanceMinor)}${due(draft.balanceDueOn)}`);
  }
  lines.push("", `Please make payment to ${draft.payee.name}.`, "", "Thank you,", draft.payee.name);
  return { subject: `${label} ${draft.number}: ${draft.show.title}${when}`, body: lines.join("\n") };
}

export function buildShowInvoiceDraft(input: ShowInvoiceInput, now: Date): ShowInvoiceDraft {
  const { summary, kind } = input;
  const date = moneyDay(input.show.startsAt);
  const issuedOn = moneyDay(now)!;
  const party = billTo(input);
  const missing: string[] = [];
  if (!party.name && !party.organization) missing.push("No buyer, contact or venue to bill.");
  if (!party.email) missing.push("No bill-to email on the deal, contact or venue.");
  if (!date) missing.push("This show has no date yet.");

  let lineItems: ShowInvoiceDraft["lineItems"];
  let totalMinor: number | null;
  if (kind === "deposit_request") {
    const { deposit } = summary;
    totalMinor = deposit.outstandingMinor && deposit.outstandingMinor > 0 ? deposit.outstandingMinor : null;
    lineItems = totalMinor == null ? [] : [{ label: "Show deposit", amountMinor: totalMinor }];
    if (totalMinor == null) {
      missing.push(deposit.status === "paid" ? "The deposit is already recorded as received."
        : deposit.status === "settled" ? "The deposit task is already checked off." : "No deposit amount is recorded for this show.");
    } else if (!deposit.dueOn) missing.push("No deposit due date is recorded.");
  } else {
    lineItems = dealLines(input);
    totalMinor = summary.dealGrossMinor;
    if (totalMinor == null) missing.push("The deal terms are incomplete, so no total is shown.");
    if (summary.deposit.receivedMinor > 0) lineItems.push({ label: "Less deposit received", amountMinor: -summary.deposit.receivedMinor });
    if (summary.deposit.checkedOffMinor > 0) lineItems.push({ label: "Less deposit (checked off as received)", amountMinor: -summary.deposit.checkedOffMinor });
    if (summary.balance.receivedMinor > 0) lineItems.push({ label: "Less balance received", amountMinor: -summary.balance.receivedMinor });
    if (summary.basis === "projected" && input.terms.dealType && input.terms.dealType !== "guarantee") {
      missing.push("Door figures are estimates until the night is settled.");
    }
  }

  const draft: Omit<ShowInvoiceDraft, "email"> = {
    draft: true,
    kind,
    number: `SB-${(date ?? issuedOn).replaceAll("-", "")}-${input.eventId.slice(-6).toUpperCase()}${kind === "deposit_request" ? "-D" : ""}`,
    issuedOn,
    currency: summary.currency,
    payee: { name: clean(input.bandName) ?? "The band" },
    billTo: party,
    show: { title: clean(input.show.title) ?? "Show", date, venue: clean(input.venue?.name) },
    lineItems,
    totalMinor,
    depositMinor: summary.deposit.dueMinor,
    depositDueOn: summary.deposit.dueOn,
    depositReceivedMinor: summary.deposit.receivedMinor,
    depositCheckedOffMinor: summary.deposit.checkedOffMinor,
    balanceMinor: kind === "deposit_request" ? null : summary.balance.dueMinor,
    balanceDueOn: summary.balance.dueOn,
    missing,
    notice: SHOW_INVOICE_NOTICE
  };
  return { ...draft, email: showInvoiceEmailText(draft) };
}
