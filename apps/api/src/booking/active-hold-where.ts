import { holdActiveFromDay } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

/** A hold is active through its last day in the band's zone. With no zone, yesterday UTC still counts so Central is not assumed. */
export function activeHoldWhere(now: Date, timeZone?: string | null): Prisma.BookingOpportunityWhereInput {
  const today = holdActiveFromDay(now, timeZone);
  return {
    stage: "hold",
    OR: [{ holdExpiresOn: null }, { holdExpiresOn: { gte: new Date(today) } }]
  };
}
