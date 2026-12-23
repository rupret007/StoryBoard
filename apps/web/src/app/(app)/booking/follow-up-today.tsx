import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { serverApiFetch } from "@/lib/api-server";
import { FollowUpQueue, type TodayDraft } from "./follow-up-queue";

type DateStop = Pick<TodayDraft, "prospectName" | "recipientId"> & {
  dateCheck: { issue: string; approvalId: string | null };
};

export async function FollowUpToday({ artistId, canManage }: { artistId: string; canManage: boolean }) {
  const rows = await serverApiFetch<(TodayDraft | DateStop)[]>("/booking-campaigns/follow-ups/today?includeDateChecks=true", {
    artistId, cache: "no-store"
  }).catch(() => null);
  const checks = rows?.filter(row => "dateCheck" in row) ?? [];
  const drafts = rows?.filter(row => "preview" in row) ?? [];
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
          <>
            {(drafts.length > 0 || !checks.length) && (
              <FollowUpQueue key={artistId} artistId={artistId} canManage={canManage} rows={drafts} />
            )}
            {checks.length > 0 && (
              <ul aria-label="Reminders paused for dates" className="space-y-2">
                {checks.map(({ prospectName, recipientId, dateCheck }) => (
                  <li key={recipientId} className="min-w-0 rounded-lg bg-[var(--surface-0)] p-3 text-sm wrap-anywhere">
                    <h3 className="font-semibold">{prospectName} · Paused</h3>
                    <p className="mt-1 text-[var(--text-secondary)]">{dateCheck.issue}</p>
                    {canManage ? (
                      <Link className="inline-flex min-h-11 items-center font-semibold text-[var(--accent)] underline"
                        href={dateCheck.approvalId ? `/approvals?reviewBand=${encodeURIComponent(artistId ?? "")}#approval-${encodeURIComponent(dateCheck.approvalId)}`
                          : `/booking?tab=campaigns&planBand=${encodeURIComponent(artistId)}#campaign-recipient-${recipientId}`}>
                        {dateCheck.approvalId ? "Review saved reminder" : "View campaign contact"}
                      </Link>
                    ) : <p className="mt-2">Ask a band member or owner to review the dates.</p>}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <p className="text-xs text-[var(--text-secondary)]">Review individual campaign drafts here. Review batches in Approvals.</p>
      </section>
    </SurfaceCard>
  );
}
