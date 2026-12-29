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

/** Without a saved end, schedule items this long after the start still count as the show night. */
const SHOW_NIGHT_MS = 12 * 60 * 60 * 1000;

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
  const ownTimes = fixedTimeline(event);
  const rawTimeline = [
    ...ownTimes,
    ...event.schedule.map((item) => ({ id: item.id, label: item.title, at: item.startsAt, endsAt: item.endsAt, location: item.location, notes: item.notes }))
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const nextIndex = rawTimeline.findIndex((item) => item.at >= now);
  const recordedEnd = event.endsAt ?? event.curfewAt ?? null;
  // Where the show stands comes from its own times. A reminder on the schedule never moves it.
  const started = event.startsAt !== null && now >= event.startsAt;
  const ended = started && recordedEnd !== null && now > recordedEnd;
  const mode: EventDayOfView["mode"] = ["completed", "cancelled"].includes(event.status)
    ? "closed"
    : !event.startsAt
      ? "date_missing"
      : started
        ? recordedEnd && !ended ? "in_progress" : "post_show"
        : recordedEnd && ownTimes.some((item) => item.at <= now) && ownTimes.some((item) => item.at >= now)
          ? "in_progress"
          : "pre_show";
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
  // Before the start, whichever comes first leads: the next schedule item or the show itself.
  // After it, an item leads only while it belongs to the show, not when it is a chore for later.
  const upcoming = nextIndex === -1 ? null : rawTimeline[nextIndex]!;
  const lastShowMoment = recordedEnd ?? (event.startsAt ? new Date(event.startsAt.getTime() + SHOW_NIGHT_MS) : null);
  const nextItem = upcoming && (event.startsAt === null || upcoming.at <= (started ? lastShowMoment! : event.startsAt)) ? upcoming : null;
  const nextWhen = nextItem ? describeWhen(nextItem.at, event.timezone, now) : null;
  const nextName = nextItem?.id === `${event.id}:set`
    ? "the set"
    // The band's own schedule titles keep their capitals; only the built-in names are lowercased.
    : nextItem?.id.startsWith(`${event.id}:`) ? nextItem.label.toLowerCase() : nextItem?.label;
  const timesAction = `Make sure everyone ${nextWhen?.soon ? `is ready for ${nextName}` : `has the times for this ${noun}`}.`;
  const save = "save what the show paid, how many people came and how it went";
  // Only a gig has an After the show form, so a rehearsal is never sent looking for one.
  const afterShowAction = noun !== "show"
    ? mode === "closed" ? "Nothing is left to do here."
      : ended || now > lastShowMoment! ? "If it is over, mark it completed." : "When it is over, mark it completed."
    : mode === "closed" || ended
      ? `If you have not yet, ${save}.`
      : now > lastShowMoment! ? `If it is over, mark it completed and ${save}.` : `When it is over, ${save}.`;
  const nextAction = mode === "closed"
    ? event.status === "cancelled" && noun === "show" ? "Write down why it was cancelled, any money still owed, and whether you will rebook it." : afterShowAction
    : started
      // Getting ready is behind the band now: only what is left tonight, then the after-show work.
      ? nextItem ? timesAction : afterShowAction
      : readiness.gaps.find((gap) => gap.severity === "high")?.nextAction
        ?? overdueTasks[0]?.title
        ?? (nextWhen?.soon ? timesAction : readiness.nextAction)
        ?? timesAction;
  const nextHeadline = (item: { label: string; at: Date }) => {
    const showDay = !started && event.startsAt ? localMoment(event.startsAt, event.timezone, now) : null;
    const itemDay = localMoment(item.at, event.timezone, now);
    return !nextWhen!.soon && showDay && itemDay && showDay.dayKey === itemDay.dayKey
      ? `This ${noun} is on ${showDay.day}. ${item.label} at ${itemDay.time}.`
      : `Next: ${item.label} ${nextWhen!.text}.`;
  };
  const headline = mode === "closed"
    ? event.status === "cancelled" ? `This ${noun} is cancelled.` : `This ${noun} is finished.`
    : mode === "date_missing"
      ? `This ${noun} has no date yet.`
      : nextItem
        ? nextHeadline(nextItem)
        : !started
          ? `This ${noun} starts ${describeWhen(event.startsAt!, event.timezone, now).text}.`
          : ended
            ? `This ${noun} has ended.`
            : recordedEnd
              ? `This ${noun} ends ${describeWhen(recordedEnd, event.timezone, now).text}.`
              : `This ${noun} has started and has no end time, so it is still open. Add the end time, or mark it completed.`;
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
