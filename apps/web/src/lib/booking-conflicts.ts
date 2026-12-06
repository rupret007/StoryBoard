export type BookingConflict = {
  kind: "show" | "hold" | "offer" | "time_off" | "travel";
  label: string;
  href: string;
};

export type BookingDateConflicts = { date: string | null; conflicts: BookingConflict[] };

const dateFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "short", month: "short", day: "numeric", timeZone: "UTC"
});

export function bookingConflictSummary({ date, conflicts }: BookingDateConflicts) {
  if (!date || !conflicts.length) return null;
  return {
    heading: `Conflicts on ${dateFormat.format(new Date(date))}:`,
    items: conflicts.map(({ label }) => label).join(" · ")
  };
}
