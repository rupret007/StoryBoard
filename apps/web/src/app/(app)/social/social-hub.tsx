"use client";

import { useState } from "react";
import { PrelaunchAnalyticsCard } from "../manager/prelaunch-analytics-card";
import { SocialInboxCard } from "../manager/social-inbox-card";
import { SocialStatusCard } from "../manager/social-status-card";
import { SocialWeeklyPlanCard } from "../manager/social-weekly-plan-card";
import { SocialClient, type SocialWorkspace } from "./social-client";
import { SocialConnections } from "./social-connections";
import { VideoLaunch } from "./video-launch";

const TABS = [
  ["compose", "Compose"],
  ["launch", "Video launch"],
  ["week", "This week"],
  ["inbox", "Inbox"],
  ["analytics", "Analytics"],
  ["connections", "Connections"]
] as const;

type Tab = (typeof TABS)[number][0];

export function SocialHub({
  artistId,
  canManage,
  isOwner,
  initial,
  connected,
  connectError,
  pagePicker,
  tab: requestedTab
}: {
  artistId: string | null;
  canManage: boolean;
  isOwner: boolean;
  initial: SocialWorkspace | null;
  connected?: string | undefined;
  connectError?: string | undefined;
  pagePicker?: string | undefined;
  /** Tab requested by a link such as a Controlled Automation receipt (?tab=inbox). */
  tab?: string | undefined;
}) {
  const [workspace, setWorkspace] = useState(initial);
  const [reviewState, setReviewState] = useState<"dirty" | "busy" | "clean">("clean");
  const linkedTab = TABS.find(([id]) => id === requestedTab)?.[0];
  const [tab, setTab] = useState<Tab>(pagePicker || connectError || connected ? "connections" : linkedTab ?? "compose");
  const [launchOpened, setLaunchOpened] = useState(tab === "launch");
  return (
    <div className="space-y-4">
      <div className="flex gap-2 overflow-x-auto" role="tablist" aria-label="Social">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`social-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`social-panel-${id}`}
            className={`min-h-11 shrink-0 rounded-lg px-3 text-sm font-semibold ${tab === id ? "bg-[var(--accent)] text-slate-950" : "border border-[var(--border)] text-[var(--text-primary)]"}`}
            disabled={tab === "compose" && id !== tab && reviewState === "busy"}
            onClick={() => {
              if (tab === "compose" && id !== tab && reviewState === "dirty" &&
                  !window.confirm("Discard unsaved changes to captions, destinations, visibility or release time?")) return;
              if (id === "launch") setLaunchOpened(true);
              setTab(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {/* The launch draft lives in memory for this band, even while another tab is selected. */}
      <div role="tabpanel" id="social-panel-launch" aria-labelledby="social-tab-launch" hidden={tab !== "launch"}>
        {!launchOpened ? null : artistId && workspace?.artist.id === artistId ? (
          <VideoLaunch key={artistId} bandName={workspace.artist.name} visible={tab === "launch"} />
        ) : (
          <p role="alert" className="text-sm text-[var(--warning)]">Choose a band before planning a video launch.</p>
        )}
      </div>
      {tab !== "launch" ? (
        <div role="tabpanel" id={`social-panel-${tab}`} aria-labelledby={`social-tab-${tab}`}>
          {tab === "compose" ? <SocialClient artistId={artistId} canManage={canManage} isOwner={isOwner} initial={workspace} setWorkspace={setWorkspace} onReviewState={setReviewState} showAccounts={false} /> : null}
          {tab === "week" && artistId ? <SocialWeeklyPlanCard artistId={artistId} canManage={canManage} part="plan" /> : null}
          {tab === "inbox" && artistId ? <SocialInboxCard artistId={artistId} canManage={canManage} /> : null}
          {tab === "analytics" && artistId ? (
            <div className="space-y-4">
              <SocialStatusCard artistId={artistId} />
              <PrelaunchAnalyticsCard artistId={artistId} />
              <SocialWeeklyPlanCard artistId={artistId} canManage={canManage} part="analytics" />
            </div>
          ) : null}
          {tab === "connections" ? (
            <SocialConnections artistId={artistId} isOwner={isOwner} initial={workspace} onRefresh={setWorkspace} connected={connected} connectError={connectError} pagePicker={pagePicker} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
