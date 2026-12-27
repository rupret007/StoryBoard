import { PageHeader } from "@storyboard/ui";
import Link from "next/link";
import { ApprovalReplyChecks } from "./approval-reply-checks";
import { ApprovalsClient } from "./approvals-client";
import { ViewerAccessNote } from "./viewer-access-note";
import { ApprovalGmailBanner } from "@/components/approval-gmail-banner";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { ApprovalWorkQueue } from "@/lib/types";

export default async function ApprovalsPage({ searchParams }: {
  searchParams: Promise<{ reviewBand?: string | string[] }>;
}) {
  let queue: ApprovalWorkQueue | null = null;
  let loadError: string | null = null;
  const access = await serverBandAccess().catch(() => null);
  const { reviewBand } = await searchParams;
  if (reviewBand !== undefined && (!access || access.artistId !== reviewBand)) {
    return <p role="alert">Choose the original band in the band menu to review this reminder.</p>;
  }

  try {
    if (!access) throw new Error("Band access unavailable");
    queue = await serverApiFetch<ApprovalWorkQueue>("/approvals/work-queue", {
      cache: "no-store",
      artistId: access.artistId
    });
  } catch {
    loadError =
      "BandDuder couldn’t load the approval queue. Refresh this page to try again.";
  }

  return (
    <div className="space-y-8">
      <ApprovalGmailBanner access={access} queue={queue} />
      <PageHeader
        title="Approvals"
        description={access?.role === "viewer" ? "" : "Review requests, approve what should go ahead, and check the results."}
      />
      {access?.role === "viewer" ? <ViewerAccessNote /> : null}
      <p className="text-sm"><Link href="/approvals/quick" className="underline">Quick approvals (phone view)</Link></p>
      <ApprovalsClient
        key={access?.artistId} artistId={access?.artistId ?? null} initialQueue={queue} loadError={loadError}
        viewer={access?.role === "viewer"}
        replyChecks={access?.isOwner ? <ApprovalReplyChecks artistId={access.artistId} /> : null}
      />
    </div>
  );
}
