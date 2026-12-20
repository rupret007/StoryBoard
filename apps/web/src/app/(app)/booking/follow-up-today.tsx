import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { serverApiFetch } from "@/lib/api-server";
import { FollowUpQueue, type TodayDraft } from "./follow-up-queue";

export async function FollowUpToday({ artistId, canManage }: { artistId: string; canManage: boolean }) {
  const rows = await serverApiFetch<TodayDraft[]>("/booking-campaigns/follow-ups/today", {
    artistId, cache: "no-store"
  }).catch(() => null);
  return (
    <SurfaceCard padding="sm">
      <section aria-labelledby="today-follow-ups" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="today-follow-ups" className="text-lg font-semibold">Follow up today</h2>
          <Link href="/approvals" className="sb-btn-ghost">All approvals</Link>
        </div>
        {rows === null ? (
          <p role="alert" className="text-sm text-[var(--danger)]">Follow-ups could not be loaded. Refresh to try again.</p>
        ) : (
          <FollowUpQueue key={artistId} artistId={artistId} canManage={canManage} rows={rows} />
        )}
        <p className="text-xs text-[var(--text-secondary)]">Review individual campaign drafts here. Review batches in Approvals.</p>
      </section>
    </SurfaceCard>
  );
}
