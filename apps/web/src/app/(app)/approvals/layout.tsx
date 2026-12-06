import type { ReactNode } from "react";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { ReplyCheckOptIn, type ReplyCheckSettings } from "./reply-check-opt-in";

export default async function ApprovalsLayout({ children }: { children: ReactNode }) {
  const access = await serverBandAccess().catch(() => null);
  const owner = access?.isOwner ? access : null;
  const settings = owner ? await serverApiFetch<ReplyCheckSettings>("/booking-replies/settings?includeSendStatus=1", {
    artistId: owner.artistId, cache: "no-store"
  }).catch(() => null) : null;
  const enabled = settings?.syncEnabled && settings.scopeReady && settings.deploymentEnabled;

  return (
    <div className="space-y-4">
      {owner && settings?.hasSentPitch && !enabled ? (
        <ReplyCheckOptIn key={owner.artistId} artistId={owner.artistId} settings={settings} />
      ) : null}
      {owner && !settings ? (
        <p role="alert" className="text-sm text-amber-100">
          Reply settings could not load. Refresh Approvals or open <a href="/booking-inbox" className="underline">Booking inbox</a>.
        </p>
      ) : null}
      {children}
    </div>
  );
}
