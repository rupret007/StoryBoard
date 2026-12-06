import { PageHeader } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { ApprovalWorkQueue } from "@/lib/types";
import { QuickQueue } from "./quick-queue";

export default async function QuickApprovalsPage() {
  let queue: ApprovalWorkQueue | null = null;
  let loadError: string | null = null;
  const access = await serverBandAccess().catch(() => null);
  try {
    if (!access) throw new Error("Band access unavailable");
    queue = await serverApiFetch<ApprovalWorkQueue>("/approvals/work-queue", { cache: "no-store", artistId: access.artistId });
  } catch {
    loadError = "The queue could not be loaded. Its status is unknown; refresh after the API is available.";
  }
  return (
    <div className="space-y-6">
      <PageHeader title="Quick approvals" description="What is waiting on you, sized for a phone." />
      <QuickQueue key={access?.artistId} artistId={access?.artistId ?? null} queue={queue} loadError={loadError} />
    </div>
  );
}
