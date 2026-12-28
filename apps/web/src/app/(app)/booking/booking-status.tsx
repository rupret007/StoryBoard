import { bookingStageLabel, describeBookingTarget, type OpsShowControlBooking } from "@storyboard/shared";

export function BookingStatus({ booking }: { booking: OpsShowControlBooking }) {
  const target = describeBookingTarget({ targetDate: booking.targetDate, stage: booking.stage });
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-[var(--text-secondary)]">
      <strong className="font-semibold text-[var(--text-primary)]">{bookingStageLabel(booking.stage)}</strong>
      <span>{target.label}</span>
      {target.note && <span className="text-[var(--warning)]">{target.note}</span>}
    </span>
  );
}
