import { instantToDateTimeLocal, isValidIanaTimeZone } from "@storyboard/shared";

export const SHOW_DAY_SCAN_DEFAULT_MS = 5 * 60 * 1000;
export const SHOW_DAY_PRESHOW_LEAD_MS = 3 * 60 * 60 * 1000;
export const SHOW_DAY_REMINDER_LEAD_MS = 30 * 60 * 1000;
export const SHOW_DAY_REMINDER_GRACE_MS = 15 * 60 * 1000;
export const SHOW_DAY_SETTLEMENT_DELAY_MS = 30 * 60 * 1000;

export type ShowDayReminderKind = "preshow" | "load_in" | "set" | "settlement";

export type ShowDayReadiness = {
  calendarFeedCurrent: boolean;
  showPacketCurrent: boolean;
};

const DASH = /[\u2010-\u2015\u2212-]/;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE = /\+?\d[\d\s().-]{7,}\d/;

export function showDayZone(timeZone?: string | null): string {
  const zone = timeZone?.trim();
  return zone && isValidIanaTimeZone(zone) ? zone : "UTC";
}

export function localDayKey(instant: Date, timeZone?: string | null): string | null {
  const local = instantToDateTimeLocal(instant, showDayZone(timeZone));
  return local.ok ? local.value.slice(0, 10) : null;
}

export function isShowDay(now: Date, startsAt: Date | null, loadInAt: Date | null, timeZone?: string | null): boolean {
  const today = localDayKey(now, timeZone);
  if (!today) return false;
  const startDay = startsAt ? localDayKey(startsAt, timeZone) : null;
  const loadDay = loadInAt ? localDayKey(loadInAt, timeZone) : null;
  return startDay === today || loadDay === today;
}

export function showDayDedupeKey(kind: ShowDayReminderKind, eventId: string, dayKey: string): string {
  return `showday_${kind}:${eventId}:${dayKey}`;
}

export function inWindow(now: Date, target: Date | null, leadMs: number, graceMs: number): boolean {
  if (!target) return false;
  const t = target.getTime();
  const n = now.getTime();
  return n >= t - leadMs && n <= t + graceMs;
}

export function settlementDueAt(input: {
  endsAt: Date | null;
  curfewAt: Date | null;
  startsAt: Date | null;
}): Date | null {
  if (input.endsAt) return new Date(input.endsAt.getTime() + SHOW_DAY_SETTLEMENT_DELAY_MS);
  if (input.curfewAt) return new Date(input.curfewAt.getTime() + SHOW_DAY_SETTLEMENT_DELAY_MS);
  if (input.startsAt) return new Date(input.startsAt.getTime() + 3 * 60 * 60 * 1000);
  return null;
}

export function dueShowDayReminders(input: {
  now: Date;
  startsAt: Date | null;
  loadInAt: Date | null;
  setAt: Date | null;
  endsAt: Date | null;
  curfewAt: Date | null;
  timeZone?: string | null;
  settlementFinalized: boolean;
}): ShowDayReminderKind[] {
  if (!isShowDay(input.now, input.startsAt, input.loadInAt, input.timeZone)) return [];
  const due: ShowDayReminderKind[] = [];
  const firstCue = input.loadInAt ?? input.startsAt;
  if (firstCue && inWindow(input.now, firstCue, SHOW_DAY_PRESHOW_LEAD_MS, 0) && input.now.getTime() < firstCue.getTime()) {
    due.push("preshow");
  }
  if (inWindow(input.now, input.loadInAt ?? input.startsAt, SHOW_DAY_REMINDER_LEAD_MS, SHOW_DAY_REMINDER_GRACE_MS)) {
    due.push("load_in");
  }
  if (inWindow(input.now, input.setAt ?? input.startsAt, SHOW_DAY_REMINDER_LEAD_MS, SHOW_DAY_REMINDER_GRACE_MS)) {
    due.push("set");
  }
  const settleAt = settlementDueAt(input);
  if (!input.settlementFinalized && settleAt && input.now.getTime() >= settleAt.getTime()) {
    const today = localDayKey(input.now, input.timeZone);
    const settleDay = localDayKey(settleAt, input.timeZone);
    if (today && settleDay && (today === settleDay || input.now.getTime() - settleAt.getTime() <= 12 * 60 * 60 * 1000)) {
      due.push("settlement");
    }
  }
  return due;
}

export function showDayAlertCopy(kind: ShowDayReminderKind, readiness?: ShowDayReadiness): string {
  let text: string;
  switch (kind) {
    case "preshow": {
      const calendar = readiness?.calendarFeedCurrent ? "current" : "needs a refresh";
      const packet = readiness?.showPacketCurrent ? "current" : "needs a refresh";
      text = [
        "Show day check",
        `Calendar feed: ${calendar}`,
        `Offline show packet: ${packet}`,
        readiness?.calendarFeedCurrent && readiness?.showPacketCurrent
          ? "Open Show Day in BandDuder."
          : "Open Show Day in BandDuder while online so the saved copy can refresh."
      ].join("\n");
      break;
    }
    case "load_in":
      text = ["Load in reminder", "Load in is coming up for tonight's show.", "Open Show Day in BandDuder."].join("\n");
      break;
    case "set":
      text = ["Set time reminder", "Set time is coming up.", "Open Show Day in BandDuder."].join("\n");
      break;
    case "settlement":
      text = [
        "Settlement reminder",
        "The show has ended. Record settlement in BandDuder.",
        "Nothing is sent until a person reviews it."
      ].join("\n");
      break;
  }
  assertCleanAlertCopy(text);
  return text;
}

export function assertCleanAlertCopy(text: string): void {
  if (DASH.test(text)) {
    throw new Error("Show day alert copy must not contain dashes");
  }
  if (EMAIL.test(text) || PHONE.test(text)) {
    throw new Error("Show day alert copy must not contain contact details");
  }
}
