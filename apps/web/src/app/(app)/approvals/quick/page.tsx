import { PageHeader } from "@storyboard/ui";
import { serverApiFetch } from "@/lib/api-server";
import type { ApprovalWorkQueue } from "@/lib/types";
import { QuickQueue } from "./quick-queue";

export default async function QuickApprovalsPage() {
  let queue: ApprovalWorkQueue | null = null;
  let loadError: string | null = null;
  try {
    queue = await serverApiFetch<ApprovalWorkQueue>("/approvals/work-queue", { cache: "no-store" });
  } catch {
    loadError = "The queue could not be loaded. Its status is unknown; refresh after the API is available.";
  }
  return (
    <div className="space-y-6">
      <PageHeader title="Quick approvals" description="What is waiting on you, sized for a phone." />
      <QuickQueue queue={queue} loadError={loadError} />
    </div>
  );
}
