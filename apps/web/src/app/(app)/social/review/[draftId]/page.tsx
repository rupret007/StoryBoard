import type { CommentReview } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { ReplyDecision } from "./reply-decision";

export default async function CommentReviewPage({ params }: { params: Promise<{ draftId: string }> }) {
  const { draftId } = await params;
  const access = await serverBandAccess().catch(() => null);
  const review = access?.isOwner && /^[A-Za-z0-9_-]{1,80}$/.test(draftId)
    ? await serverApiFetch<CommentReview>(`/manager/social-inbox/comment-review/${draftId}`, {
      artistId: access.artistId, cache: "no-store"
    }).catch(() => null)
    : null;

  if (!access?.isOwner || !review || review.artistId !== access.artistId ||
      review.operatorId !== access.operatorId || review.draftId !== draftId) {
    return (
      <SurfaceCard>
        <h1 className="text-lg font-semibold">Reply unavailable</h1>
        <p className="mt-2 text-sm">Check the active band and your access. The draft may have changed or already been reviewed.</p>
        <a className="sb-btn-secondary mt-4" href="/social?tab=inbox">Open Social inbox</a>
      </SurfaceCard>
    );
  }
  return (
    <div className="mx-auto max-w-xl space-y-3 [overflow-wrap:anywhere]">
      <div>
        <p className="sb-kicker">{access.artistName} · {review.platform}</p>
        <h1 className="mt-1 text-2xl font-semibold">Review one reply</h1>
      </div>
      <SurfaceCard>
        <p className="text-sm text-[var(--text-secondary)]">Recorded comment from <strong className="whitespace-pre-wrap">{review.author}</strong></p>
        <p className="mt-2 whitespace-pre-wrap">{review.comment}</p>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">The provider account and original post have not been verified.</p>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">Approving saves this recorded wording in BandDuder. It does not identify the provider account or prove delivery.</p>
        <div className="my-4 border-t border-[var(--border)]" />
        <h2 className="text-sm font-semibold text-[var(--accent)]">{review.skipOnly ? "Needs your attention" : "Your reply"}</h2>
        <ReplyDecision key={review.draftId} review={review} />
      </SurfaceCard>
      <a href="/social?tab=inbox" className="sb-btn-ghost">Open Social inbox</a>
    </div>
  );
}
