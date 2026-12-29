import { formatRecordedShowTime, isTaskOverdueByUtcDay } from "@storyboard/shared";
import type { ShowReadiness } from "./event-readiness";

export type DayOfTimelineItem = {
  id: string;
  label: string;
  at: string;
  endsAt: string | null;
  location: string | null;
  notes: string | null;
  state: "passed" | "next" | "later";
  minutesUntil: number;
};

export type EventDayOfView = {
  eventId: string;
  mode: "date_missing" | "pre_show" | "in_progress" | "post_show" | "closed";
  observedAt: string;
  headline: string;
  nextAction: string;
  nextCheckpoint: DayOfTimelineItem | null;
  timeline: DayOfTimelineItem[];
  openTaskCount: number;
  overdueTaskCount: number;
  unavailableCount: number;
  unresolvedAvailabilityCount: number;
  expectedFeeMinor: number | null;
  expectedDepositMinor: number;
  recordedPaidMinor: number;
  openInvoiceBalanceMinor: number;
  depositRemainingMinor: number;
  currency: string;
  currencyReviewInvoiceCount: number;
  currencyReviewCurrencies: string[];
  currencyReviewMessage: string | null;
  evidenceIds: string[];
};

export type EventDayOfInput = {
  id: string;
  type?: string | null;
  status: string;
  startsAt: Date | null;
  timezone?: string | null;
  endsAt?: Date | null;
  loadInAt?: Date | null;
  soundcheckAt?: Date | null;
  doorsAt?: Date | null;
  setAt?: Date | null;
  curfewAt?: Date | null;
  guaranteeMinor?: number | null;
  depositMinor?: number | null;
  currency: string;
  participants: { id: string; bandMemberId: string; response: string }[];
  tasks: { id: string; title: string; status: string; dueAt: Date | null }[];
  schedule: { id: string; title: string; startsAt: Date; endsAt: Date | null; location: string | null; notes: string | null }[];
  deals: { id: string; status: string; currency?: string; offerAmountMinor?: number | null; depositMinor?: number | null; invoices?: DayOfInvoice[] }[];
  invoices: DayOfInvoice[];
};

type DayOfInvoice = { id: string; totalMinor: number; paidMinor: number; status: string; currency: string };

function recordedCurrency(value: string | undefined | null): string | null {
  const recorded = value?.trim();
  return recorded ? recorded.toUpperCase() : null;
}

function matchesEventCurrency(value: string | undefined | null, eventCurrency: string): boolean {
  const recorded = recordedCurrency(value);
  return recorded === null || recorded === recordedCurrency(eventCurrency);
}

function describeCurrencyReview(count: number, currencies: string[], eventCurrency: string): string | null {
  if (count <= 0) return null;
  const listed = currencies.join(", ");
  const noun = count === 1 ? "invoice" : "invoices";
  const verb = count === 1 ? "It is" : "They are";
  return `${count} ${noun} in ${listed} need${count === 1 ? "s" : ""} review. ${verb} not included in these ${eventCurrency} totals; BandDuder did not convert ${count === 1 ? "it" : "them"}.`;
}

function unique(values: string[]) { return [...new Set(values)]; }
function fixedTimeline(event: EventDayOfInput) {
  return [
    ["load-in", "Load-in", event.loadInAt],
    ["soundcheck", "Soundcheck", event.soundcheckAt],
    ["doors", "Doors", event.doorsAt],
    ["set", "Set time", event.setAt],
    ["curfew", "Curfew", event.curfewAt]
  ].filter((item): item is [string, string, Date] => item[2] instanceof Date).map(([key, label, at]) => ({ id: `${event.id}:${key}`, label, at, endsAt: null, location: null, notes: null }));
}

type LocalMoment = { dayKey: string; day: string; time: string };

/** The day and clock time where the show is, or null when its timezone is missing or invalid. */
function localMoment(at: Date, timezone: string | null | undefined, now: Date): LocalMoment | null {
  if (!timezone) return null;
  try {
    const part = (value: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...options, timeZone: timezone }).format(value);
    const sameYear = part(at, { year: "numeric" }) === part(now, { year: "numeric" });
    return {
      dayKey: new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: timezone }).format(at),
      day: part(at, { weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }),
      time: part(at, { hour: "numeric", minute: "2-digit", timeZoneName: "short" })
    };
  } catch {
    return null;
  }
}

/** Says when something happens the way a person would: minutes when close, then today, tomorrow, or the date. */
function describeWhen(at: Date, timezone: string | null | undefined, now: Date): { text: string; soon: boolean } {
  const minutes = Math.round((at.getTime() - now.getTime()) / 60000);
  if (minutes <= 0) return { text: "now", soon: true };
  if (minutes < 60) return { text: `in ${minutes} minute${minutes === 1 ? "" : "s"}`, soon: true };
  const local = localMoment(at, timezone, now);
  if (!local) return { text: `on ${formatRecordedShowTime(at.toISOString(), timezone)}`, soon: minutes < 24 * 60 };
  const today = localMoment(now, timezone, now)!.dayKey;
  const daysAway = Math.round((Date.parse(local.dayKey) - Date.parse(today)) / 86_400_000);
  if (daysAway === 0) return { text: `today at ${local.time}`, soon: true };
  if (daysAway === 1) return { text: `tomorrow at ${local.time}`, soon: true };
  return { text: `on ${local.day} at ${local.time}`, soon: false };
}

export function deterministicEventDayOf(event: EventDayOfInput, readiness: ShowReadiness, activeMembers: { id: string }[], now = new Date()): EventDayOfView {
  const rawTimeline = [
    ...fixedTimeline(event),
    ...event.schedule.map((item) => ({ id: item.id, label: item.title, at: item.startsAt, endsAt: item.endsAt, location: item.location, notes: item.notes }))
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const nextIndex = rawTimeline.findIndex((item) => item.at >= now);
  const upcomingStart = nextIndex === -1 && event.startsAt && now < event.startsAt ? event.startsAt : null;
  const recordedEnd = event.curfewAt ?? event.endsAt ?? null;
  const mode: EventDayOfView["mode"] = ["completed", "cancelled"].includes(event.status)
    ? "closed"
    : !event.startsAt
      ? "date_missing"
      : upcomingStart || (rawTimeline[0] && now < rawTimeline[0].at)
        ? "pre_show"
        : recordedEnd && now <= recordedEnd
          ? "in_progress"
          : "post_show";
  const timeline: DayOfTimelineItem[] = rawTimeline.map((item, index) => ({
    id: item.id,
    label: item.label,
    at: item.at.toISOString(),
    endsAt: item.endsAt?.toISOString() ?? null,
    location: item.location,
    notes: item.notes,
    state: item.at < now ? "passed" : mode !== "closed" && index === nextIndex ? "next" : "later",
    minutesUntil: Math.round((item.at.getTime() - now.getTime()) / 60000)
  }));
  const nextCheckpoint = timeline.find((item) => item.state === "next") ?? null;
  const openTasks = event.tasks.filter((task) => task.status !== "done");
  const overdueTasks = openTasks.filter((task) => isTaskOverdueByUtcDay(task.dueAt, now));
  const responseByMember = new Map(event.participants.map((participant) => [participant.bandMemberId, participant.response]));
  const unavailableCount = activeMembers.filter((member) => responseByMember.get(member.id) === "unavailable").length;
  const unresolvedAvailabilityCount = activeMembers.filter((member) => !responseByMember.has(member.id) || ["unknown", "tentative"].includes(responseByMember.get(member.id) ?? "unknown")).length;
  const eventCurrency = recordedCurrency(event.currency) ?? event.currency;
  const matchingDeals = event.deals.filter((deal) => matchesEventCurrency(deal.currency, eventCurrency));
  const acceptedDeal = matchingDeals.find((deal) => ["accepted", "completed"].includes(deal.status));
  const expectedFeeMinor = acceptedDeal?.offerAmountMinor ?? event.guaranteeMinor ?? null;
  const expectedDepositMinor = Math.max(event.depositMinor ?? 0, ...matchingDeals.map((deal) => deal.depositMinor ?? 0), 0);
  const invoices = [...event.invoices, ...event.deals.flatMap((deal) => deal.invoices ?? [])].filter((invoice, index, rows) => rows.findIndex((candidate) => candidate.id === invoice.id) === index);
  const payableInvoices = invoices.filter((invoice) => invoice.status !== "voided");
  const compatibleInvoices = payableInvoices.filter((invoice) => matchesEventCurrency(invoice.currency, eventCurrency));
  const foreignInvoices = payableInvoices.filter((invoice) => !matchesEventCurrency(invoice.currency, eventCurrency));
  const currencyReviewCurrencies = unique(foreignInvoices.map((invoice) => recordedCurrency(invoice.currency)).filter((value): value is string => Boolean(value))).sort();
  const currencyReviewInvoiceCount = foreignInvoices.length;
  const currencyReviewMessage = describeCurrencyReview(currencyReviewInvoiceCount, currencyReviewCurrencies, eventCurrency);
  const recordedPaidMinor = compatibleInvoices.reduce((sum, invoice) => sum + invoice.paidMinor, 0);
  const openInvoiceBalanceMinor = compatibleInvoices.reduce((sum, invoice) => sum + Math.max(0, invoice.totalMinor - invoice.paidMinor), 0);
  const depositRemainingMinor = Math.max(0, expectedDepositMinor - recordedPaidMinor);
  const noun = !event.type || event.type === "gig" ? "show" : event.type === "rehearsal" ? "rehearsal" : "event";
  const nextAt = nextIndex === -1 ? null : rawTimeline[nextIndex]!.at;
  const nextWhen = nextCheckpoint && nextAt ? describeWhen(nextAt, event.timezone, now) : null;
  const started = event.startsAt !== null && now >= event.startsAt;
  const over = mode === "closed" || (started && recordedEnd !== null && now > recordedEnd);
  const afterShowAction = `${over ? "If you have not yet" : "When it is over"}, save ${noun === "show" ? "what the show paid, how many people came and how it went" : "how it went"}.`;
  // The band's own schedule titles keep their capitals; only the built-in names are lowercased.
  const nextName = nextCheckpoint?.id === `${event.id}:set`
    ? "the set"
    : nextCheckpoint?.id.startsWith(`${event.id}:`) ? nextCheckpoint.label.toLowerCase() : nextCheckpoint?.label;
  const timesAction = nextWhen?.soon
    ? `Make sure everyone is ready for ${nextName}.`
    : (started ? null : readiness.nextAction) ?? `Make sure everyone has the times for this ${noun}.`;
  const nextAction = mode === "closed"
    ? event.status === "cancelled" ? "Write down why it was cancelled, any money still owed, and whether you will rebook it." : afterShowAction
    : started
      // Getting ready is behind the band now: only what is left tonight, then the after-show work.
      ? nextCheckpoint ? timesAction : afterShowAction
      : readiness.gaps.find((gap) => gap.severity === "high")?.nextAction
        ?? overdueTasks[0]?.title
        ?? (nextCheckpoint ? timesAction : readiness.nextAction)
        ?? `Update this ${noun} if anything changes.`;
  const nextHeadline = () => {
    const showDay = event.startsAt && event.startsAt > now ? localMoment(event.startsAt, event.timezone, now) : null;
    const nextDay = localMoment(nextAt!, event.timezone, now);
    return !nextWhen!.soon && showDay && nextDay && showDay.dayKey === nextDay.dayKey
      ? `This ${noun} is on ${showDay.day}. ${nextCheckpoint!.label} at ${nextDay.time}.`
      : `Next: ${nextCheckpoint!.label} ${nextWhen!.text}.`;
  };
  const headline = mode === "closed"
    ? event.status === "cancelled" ? `This ${noun} is cancelled.` : `This ${noun} is finished.`
    : mode === "date_missing"
      ? `This ${noun} has no date yet.`
      : upcomingStart
        ? `This ${noun} starts ${describeWhen(upcomingStart, event.timezone, now).text}.`
        : nextCheckpoint
          ? nextHeadline()
          : mode === "in_progress"
            ? `This ${noun} ends ${describeWhen(recordedEnd!, event.timezone, now).text}.`
            : !recordedEnd
              ? `This ${noun} has started and has no end time, so it is still open. Add the end time, or mark it completed.`
              : `This ${noun} has ended.`;
  return {
    eventId: event.id,
    mode,
    observedAt: now.toISOString(),
    headline,
    nextAction,
    nextCheckpoint,
    timeline,
    openTaskCount: openTasks.length,
    overdueTaskCount: overdueTasks.length,
    unavailableCount,
    unresolvedAvailabilityCount,
    expectedFeeMinor,
    expectedDepositMinor,
    recordedPaidMinor,
    openInvoiceBalanceMinor,
    depositRemainingMinor,
    currency: event.currency,
    currencyReviewInvoiceCount,
    currencyReviewCurrencies,
    currencyReviewMessage,
    evidenceIds: unique([event.id, ...readiness.evidenceIds, ...openTasks.map((task) => task.id), ...invoices.map((invoice) => invoice.id), ...event.schedule.map((item) => item.id)])
  };
}
