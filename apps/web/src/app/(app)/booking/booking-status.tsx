import { bookingStageLabel, describeBookingTarget } from "@storyboard/shared";
import { ArrowRight, CalendarDays } from "lucide-react";
import type { BookingOpportunity } from "@/lib/types";
import { formatBandLocalDate } from "@/lib/band-local-time";
import { dealNextStep, dealWorkspaceLink } from "@/lib/booking-deal-copy";

function bookingLink({ id, stage, event }: BookingOpportunity, canManage: boolean) {
  const destination = canManage ? dealWorkspaceLink(stage, event?.id) : null;
  if (destination) return destination;
  const key = encodeURIComponent(id);
  return {
    href: `/booking?opportunity=${key}#opportunity-${key}`,
    label: canManage && stage === "hold" ? "Review hold" : "View booking"
  };
}

export function BookingStatus({ booking, canManage, placement }: {
  booking: BookingOpportunity;
  canManage: boolean;
  placement: "booking" | "shows" | "summary";
}) {
  const { title, stage, targetDate } = booking;
  const target = describeBookingTarget({ stage, targetDate });
  const link = placement === "summary" || stage === "closed" ? null : bookingLink(booking, canManage);
  const onShows = placement === "shows";
  return (
    <section aria-label="Current booking" className="min-w-0 [overflow-wrap:anywhere]">
      <p className="text-lg font-semibold text-[var(--text-primary)]">{title}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className={stage === "hold" ? "font-semibold text-[var(--warning)]" : "font-semibold"}>
          {bookingStageLabel(stage)}
        </span>
        <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
          <CalendarDays className="h-4 w-4" aria-hidden />
          {target.timing === "none" ? "Date not set" : formatBandLocalDate(targetDate, "UTC")}
        </span>
      </div>
      {target.note && <p className="mt-2 text-sm text-[var(--warning)]">{target.note}</p>}
      <p id="booking-next-step" className="mt-3 text-sm leading-relaxed" data-testid={onShows ? "ops-show-control-next" : undefined}>
        {dealNextStep(stage, canManage)}
      </p>
      {link && (
        <a href={link.href} aria-describedby="booking-next-step" className="sb-btn-primary mt-4 w-full justify-center sm:w-auto"
          data-testid={onShows ? "ops-show-control-primary" : undefined}>
          {link.label}
          <ArrowRight className="h-4 w-4" aria-hidden />
        </a>
      )}
    </section>
  );
}
