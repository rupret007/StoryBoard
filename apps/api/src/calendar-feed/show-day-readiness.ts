const DAY_MS = 86_400_000;

export type ShowDayFeedSnapshot = {
  activeTokenCount: number;
  eventStartsAt: Date | null;
  eventArtistId: string | null;
  expectedArtistId: string;
  now: Date;
};

export type ShowDayPacketSnapshot = {
  eventArtistId: string | null;
  expectedArtistId: string;
  eventUpdatedAt: Date | null;
  setlistId: string | null;
  setlistArtistId: string | null;
  setlistUpdatedAt: Date | null;
};

/** Calendar feed is current when this band has an active token and today's show sits in the live feed window. */
export function calendarFeedIsCurrent(snapshot: ShowDayFeedSnapshot): boolean {
  if (snapshot.activeTokenCount < 1) return false;
  if (!snapshot.eventStartsAt || snapshot.eventArtistId !== snapshot.expectedArtistId) return false;
  const from = snapshot.now.getTime() - 30 * DAY_MS;
  const until = snapshot.now.getTime() + 365 * DAY_MS;
  const start = snapshot.eventStartsAt.getTime();
  return start >= from && start <= until;
}

/** Offline packet source is current when the show and any linked setlist belong to this band and have saved timestamps. */
export function showPacketIsCurrent(snapshot: ShowDayPacketSnapshot): boolean {
  if (snapshot.eventArtistId !== snapshot.expectedArtistId || !snapshot.eventUpdatedAt) return false;
  if (!snapshot.setlistId) return true;
  return snapshot.setlistArtistId === snapshot.expectedArtistId && Boolean(snapshot.setlistUpdatedAt);
}
