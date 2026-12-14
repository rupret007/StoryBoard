import { SETTLE_PROMPT_AFTER_HOURS, SETTLE_PROMPT_WINDOW_DAYS, unsettledShowsHint } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

const DAY_MS = 86_400_000;
const HINT_READ_LIMIT = 50;

/**
 * This band's past gigs still waiting to be settled, in the same window as
 * Today's settle prompt. Read-only; titles, days and recorded guarantees only.
 */
export async function loadUnsettledShows(db: Prisma.TransactionClient, artistId: string, now: Date, bandZone: string | null | undefined) {
  const rows = await db.bandEvent.findMany({
    where: {
      artistId, type: "gig", status: { in: ["confirmed", "completed"] },
      startsAt: { gte: new Date(now.getTime() - SETTLE_PROMPT_WINDOW_DAYS * DAY_MS), lte: new Date(now.getTime() - SETTLE_PROMPT_AFTER_HOURS * 3_600_000) },
      OR: [{ settlement: null }, { settlement: { is: { artistId, status: { in: ["draft", "ready"] } } } }]
    },
    select: {
      id: true, title: true, status: true, startsAt: true, timezone: true, guaranteeMinor: true, currency: true,
      attendance: true, grossRevenueMinor: true, postShowNotes: true, relationshipOutcome: true,
      settlement: { select: { status: true } }
    },
    orderBy: [{ startsAt: "desc" }, { id: "asc" }],
    take: HINT_READ_LIMIT
  });
  return unsettledShowsHint(rows, now, bandZone);
}
