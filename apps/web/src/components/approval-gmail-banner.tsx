import { isCampaignOutboundActionType } from "@storyboard/shared";
import type { ApprovalWorkQueue } from "@/lib/types";
import { ConnectGmailBanner } from "./connect-gmail-banner";

/** Gmail setup on Approvals, only while an email waits for a decision or to be carried out. Posts and promotion need no Gmail. */
export function ApprovalGmailBanner({ access, queue }: {
  access: { artistId: string; artistName: string; canManage: boolean; isOwner: boolean } | null;
  queue: ApprovalWorkQueue | null;
}) {
  const emailWaiting = Boolean(queue && [...queue.pendingDecision, ...queue.readyToExecute]
    .some((item) => isCampaignOutboundActionType(item.actionType)));
  if (!access?.canManage || !emailWaiting) return null;
  return <ConnectGmailBanner key={access.artistId} artistId={access.artistId} artistName={access.artistName} canConnectBand={access.isOwner} emailWaiting />;
}
