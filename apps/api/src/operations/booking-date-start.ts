// Only use this when copying the booking target, never on a supplied show
// start. The booking calendar stores days at midnight or noon UTC.
export function bookingTargetTiming(targetDate: Date | null) {
  return {
    startsAt: targetDate,
    startIsBookingDate: Boolean(targetDate && /T(?:00|12):00:00\.000Z$/.test(targetDate.toISOString()))
  };
}

export function publicShowTiming(event: {
  startsAt: Date | null;
  startIsBookingDate?: boolean;
  opportunity?: { targetDate: Date | null } | null;
}) {
  const startsAt = event.startIsBookingDate ? null : event.startsAt;
  const day = event.startIsBookingDate ? event.startsAt : event.opportunity?.targetDate;
  return { startsAt, bookingDate: startsAt ? null : day?.toISOString().slice(0, 10) ?? null };
}
