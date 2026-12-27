import { PageHeader } from "@storyboard/ui";
import { ApprovalGmailBanner } from "@/components/approval-gmail-banner";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { ApprovalWorkQueue } from "@/lib/types";
import { ApprovalReplyChecks } from "../approval-reply-checks";
import { ViewerAccessNote } from "../viewer-access-note";
import { QuickQueue } from "./quick-queue";

export default async function QuickApprovalsPage() {
  let queue: ApprovalWorkQueue | null = null;
  let loadError: string | null = null;
  const access = await serverBandAccess().catch(() => null);
  try {
    if (!access) throw new Error("Band access unavailable");
    queue = await serverApiFetch<ApprovalWorkQueue>("/approvals/work-queue", { cache: "no-store", artistId: access.artistId });
  } catch {
    loadError = "BandDuder couldn’t load the approval queue. Refresh this page to try again.";
  }
  return (
    <div className="space-y-6">
      <ApprovalGmailBanner access={access} queue={queue} />
      <PageHeader title="Quick approvals" description={access?.role === "viewer" ? "" : "What is waiting on you, sized for a phone."} />
      {access?.role === "viewer" ? <ViewerAccessNote /> : null}
      <QuickQueue
        key={access?.artistId} artistId={access?.artistId ?? null} queue={queue} loadError={loadError}
        replyChecks={access?.isOwner ? <ApprovalReplyChecks artistId={access.artistId} /> : null}
      />
    </div>
  );
}
