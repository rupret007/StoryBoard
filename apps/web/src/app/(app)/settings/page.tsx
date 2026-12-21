import { ProviderCard } from "./provider-card";
import { BandVoiceMemoryCard } from "./band-voice-memory-card";
import { PlanUsageCard } from "@/components/plan-usage-card";
import { WorkflowNotificationsStrip } from "@/components/workflow-notifications-strip";
import { IntegrationStatusStrip } from "@/components/integration-status-strip";
import { NotificationsClient } from "@/app/(app)/notifications/notifications-client";
import { ControlledAutomationCard } from "@/components/controlled-automation-card";
import type { BandAutomationView } from "@storyboard/shared";
import { BandDataClient } from "./band-data-client";
import { EmptyState, PageHeader } from "@storyboard/ui";
import { serverApiFetch } from "@/lib/api-server";
import { Bell } from "lucide-react";
import Link from "next/link";

type AuthMeResponse = {
  memberships: {
    artistId: string;
    role: string;
  }[];
  currentArtistId: string | null;
};

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ billing?: string }> }) {
  let me: AuthMeResponse | null = null;
  try {
    me = await serverApiFetch<AuthMeResponse>("/auth/me", {
      cache: "no-store"
    });
  } catch {
    return (
      <div className="space-y-8">
        <PageHeader title="Settings" description="Telegram and escalation settings for this band." />
        <p role="alert" className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4 text-sm text-[var(--text-primary)]">
          Notification settings could not verify your session. Refresh to try again.
        </p>
      </div>
    );
  }

  const activeArtistId =
    me.currentArtistId &&
    me.memberships.some((m) => m.artistId === me.currentArtistId)
      ? me.currentArtistId
      : me.memberships[0]?.artistId;

  if (!activeArtistId) {
    return (
      <div className="space-y-8">
        <PageHeader title="Settings" description="Telegram and escalation settings for this band." />
        <EmptyState
          title="No band on this account"
          description="Create or join a band before changing notification settings. A blank page is not the same as empty settings."
          icon={<Bell className="h-6 w-6" />}
          action={<Link href="/" className="sb-btn-secondary">Back to BandDuder</Link>}
        />
      </div>
    );
  }

  const role = me.memberships.find((m) => m.artistId === activeArtistId)?.role;
  const isOwner = role === "owner";
  let automation: BandAutomationView | null = null;
  try {
    automation = await serverApiFetch<BandAutomationView>("/automation", { artistId: activeArtistId, cache: "no-store" });
  } catch {
    automation = null;
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Settings"
        description="Manage your band’s plan, automation and notifications."
      />
      <PlanUsageCard key={`billing-${activeArtistId}`} artistId={activeArtistId} isOwner={isOwner} result={(await searchParams).billing} />
      <ProviderCard key={`provider-${activeArtistId}`} artistId={activeArtistId} isOwner={isOwner} />
      <BandVoiceMemoryCard key={`voice-${activeArtistId}`} artistId={activeArtistId} isOwner={isOwner} />
      <ControlledAutomationCard key={activeArtistId} artistId={activeArtistId} initial={automation} />
      <section aria-label="Band status" data-testid="workspace-status-strips" className="space-y-3">
        <WorkflowNotificationsStrip artistId={activeArtistId} />
        <IntegrationStatusStrip artistId={activeArtistId} canConnectGoogle={isOwner} />
      </section>
      <NotificationsClient artistId={activeArtistId} isOwner={isOwner} />
      {isOwner ? <BandDataClient artistId={activeArtistId} /> : null}
    </div>
  );
}
