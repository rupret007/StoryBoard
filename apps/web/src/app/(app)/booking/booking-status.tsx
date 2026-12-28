import { bookingStageLabel, describeBookingTarget, type OpsShowControlBooking } from "@storyboard/shared";
import { formatBandLocalDate } from "@/lib/band-local-time";

export function BookingStatus({ booking }: { booking: OpsShowControlBooking }) {
  const target = describeBookingTarget({ targetDate: booking.targetDate, stage: booking.stage });
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-[var(--text-secondary)]">
      <strong className="font-semibold text-[var(--text-primary)]">{bookingStageLabel(booking.stage)}</strong>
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
