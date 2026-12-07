import { bandToday, isValidIanaTimeZone } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

/** A hold is active through its last day in the band's zone. Legacy holds can have no deadline. */
export function activeHoldWhere(now: Date, timeZone?: string | null): Prisma.BookingOpportunityWhereInput {
  const zone = timeZone?.trim();
  const today = bandToday(now, zone && isValidIanaTimeZone(zone) ? zone : "America/Chicago");
  return {
    stage: "hold",
    OR: [{ holdExpiresOn: null }, { holdExpiresOn: { gte: new Date(today) } }]
  };
}
