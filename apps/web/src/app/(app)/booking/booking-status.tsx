import { bookingStatusLabel } from "@/lib/booking-deal-copy";
import { describeBookingTarget } from "@storyboard/shared";
import type { BookingOpportunity } from "@/lib/types";
import { formatBandLocalDate } from "@/lib/band-local-time";

export function BookingStatus({ booking }: { booking: BookingOpportunity }) {
  const venue = booking.venue?.name.trim();
  const target = describeBookingTarget({ targetDate: booking.targetDate, stage: booking.stage });
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-[var(--text-secondary)]">
      {venue && !booking.title.toLowerCase().includes(venue.toLowerCase()) && (
        <span className="basis-full">{venue}</span>
      )}
      <strong className="font-semibold text-[var(--text-primary)]">{bookingStatusLabel(booking)}</strong>
      {booking.targetDate && target.timing !== "none" ? (
        <time dateTime={booking.targetDate}>
          {booking.stage !== "hold" && booking.stage !== "confirmed" ? "Proposed for " : null}
          {formatBandLocalDate(booking.targetDate, "UTC")}
        </time>
      ) : <span>{target.label}</span>}
      {target.note && <span className="text-[var(--warning)]">{target.note}</span>}
    </span>
  );
}
