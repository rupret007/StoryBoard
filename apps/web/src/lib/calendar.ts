import { zonedDay } from "@storyboard/shared";

export function isCalendarMonth(value: unknown): value is string {
  return typeof value === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function shiftCalendarMonth(month: string, by: number): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().split("T")[0]!.slice(0, -3);
}

export function calendarMonthRange(month: string) {
  const first = new Date(`${month}-01T00:00:00Z`);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return { from: `${month}-01`, to: last.toISOString().slice(0, 10) };
}

export function calendarMonthWeeks(month: string): Date[][] {
  const { from, to } = calendarMonthRange(month);
  const first = new Date(from);
  const offset = first.getUTCDay();
  const weekCount = Math.ceil((offset + new Date(to).getUTCDate()) / 7);
  return Array.from({ length: weekCount }, (_, week) =>
    Array.from({ length: 7 }, (_, day) => {
      const date = new Date(first);
      date.setUTCDate(1 - offset + week * 7 + day);
      return date;
    })
  );
}

/** Today's calendar date in the band zone. Missing zones use Central, not UTC. */
export function calendarToday(now: Date = new Date(), timeZone?: string | null) {
  return zonedDay(now, timeZone) ?? now.toISOString().slice(0, 10);
}

export function groupCalendarEvents<T extends { localDate: string }>(events: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const event of events) {
    const group = groups.get(event.localDate);
    if (group) group.push(event);
    else groups.set(event.localDate, [event]);
  }
  return new Map([...groups].sort(([a], [b]) => a.localeCompare(b)));
}
