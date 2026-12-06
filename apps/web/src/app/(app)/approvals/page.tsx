import { PageHeader } from "@storyboard/ui";
import Link from "next/link";
import { ApprovalsClient } from "./approvals-client";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { ApprovalWorkQueue } from "@/lib/types";

export default async function ApprovalsPage() {
  let queue: ApprovalWorkQueue | null = null;
  let loadError: string | null = null;
  const access = await serverBandAccess().catch(() => null);

  try {
    if (!access) throw new Error("Band access unavailable");
    queue = await serverApiFetch<ApprovalWorkQueue>("/approvals/work-queue", {
      cache: "no-store",
      artistId: access.artistId
    });
  } catch {
    loadError =
      "StoryBoard could not load the approval queue. Its status is unknown; refresh after the API is available.";
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Approval center"
        description="Decide what may proceed, run approved work deliberately, and preserve append-only evidence when a provider outcome must be checked."
      />
      <p className="text-sm"><Link href="/approvals/quick" className="underline">Quick approvals (phone view)</Link></p>
      <ApprovalsClient key={access?.artistId} artistId={access?.artistId ?? null} initialQueue={queue} loadError={loadError} />
    </div>
  );
}
