import { serverApiFetch } from "@/lib/api-server";
import { ReplyCheckOptIn, type ReplyCheckSettings } from "./reply-check-opt-in";

export async function ApprovalReplyChecks({ artistId }: { artistId: string }) {
  const settings = await serverApiFetch<ReplyCheckSettings>("/booking-replies/settings?includeSendStatus=1", {
    artistId, cache: "no-store"
  }).catch(() => null);

  if (!settings) {
    return (
      <p role="alert" className="text-sm text-amber-100">
        Reply settings could not load. Refresh Approvals or open <a href="/booking-inbox" className="underline">Booking inbox</a>.
      </p>
    );
  }
  const enabled = settings.syncEnabled && settings.scopeReady && settings.deploymentEnabled;
  return settings.hasSentPitch && !enabled ? (
    <ReplyCheckOptIn key={artistId} artistId={artistId} settings={settings} />
  ) : null;
}
