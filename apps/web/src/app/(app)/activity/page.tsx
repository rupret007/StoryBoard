import { EmptyState, PageHeader } from "@storyboard/ui";
import { Activity as ActivityIcon } from "lucide-react";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { AuditEvent } from "@/lib/types";
import { ActivityTimeline } from "./timeline";
import { AuditExport } from "./audit-export";

export default async function ActivityPage() {
  let events: AuditEvent[] = [];
  let exportArtistId: string | null = null;
  let loadError = "";
  try {
    const { artistId, isOwner } = await serverBandAccess();
    if (isOwner) exportArtistId = artistId;
    events = await serverApiFetch<AuditEvent[]>("/audit-events?take=80", {
      artistId,
      cache: "no-store"
    });
  } catch {
    loadError = "Activity could not be loaded. Refresh the page to see recent changes.";
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Activity"
        description="See what changed for your band, from booking replies to approvals."
        actions={exportArtistId && events.length > 0 ? <a className="sb-btn-secondary" href="#activity-export">Export activity</a> : null}
      />

      {loadError ? (
        <p role="alert" className="text-sm text-[var(--warning)]">
          {loadError}
        </p>
      ) : events.length === 0 ? (
        <EmptyState
          title="No activity yet"
          description="Your band’s bookings, replies and approvals will appear here."
          icon={<ActivityIcon className="h-6 w-6" />}
        />
      ) : (
        <ActivityTimeline events={events} />
      )}
      {exportArtistId && <AuditExport key={exportArtistId} artistId={exportArtistId} />}
    </div>
  );
}
