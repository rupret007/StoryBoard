import { serverSession } from "@/lib/api-server";

// A new tab inherits the latest session cookie, even if the pitch is still
// open for a different band. The URL can restrict a read, never select a band.
export async function bookingSource(planBand: string | string[] | undefined) {
  if (planBand === undefined) return null;
  const session = await serverSession();
  const current = session.memberships.find(m => m.artistId === session.currentArtistId) ?? session.memberships[0];
  const target = session.memberships.find(m => m.artistId === planBand);
  if (!target || (target.role !== "owner" && target.role !== "member")) {
    return { notice: <div role="alert" className="space-y-2">
      <h1 className="text-xl font-semibold">Booking details unavailable</h1>
      <p>Check your band access before opening this link again.</p>
    </div> };
  }
  if (current?.artistId !== target.artistId) {
    return { notice: <div role="alert" className="space-y-2 wrap-anywhere">
      <h1 className="text-xl font-semibold">This link is for another band</h1>
      <p>Choose <strong>{target.artistName}</strong> in the band menu to open this record.</p>
      <p className="text-sm text-[var(--text-secondary)]">Your private draft stays in the original tab.</p>
    </div> };
  }
  return { session };
}
