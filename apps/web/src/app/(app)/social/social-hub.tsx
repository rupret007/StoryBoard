"use client";

import { useState } from "react";
import { PrelaunchAnalyticsCard } from "../manager/prelaunch-analytics-card";
import { SocialInboxCard } from "../manager/social-inbox-card";
import { SocialStatusCard } from "../manager/social-status-card";
import { SocialWeeklyPlanCard } from "../manager/social-weekly-plan-card";
import { SocialClient, type SocialWorkspace } from "./social-client";
import { SocialConnections } from "./social-connections";

const TABS = [
  ["compose", "Compose"],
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
  const linkedTab = TABS.find(([id]) => id === requestedTab)?.[0];
  const [tab, setTab] = useState<Tab>(pagePicker || connectError || connected ? "connections" : linkedTab ?? "compose");

  function selectTab(id: Tab) {
    // Leaving the weekly plan must let the same Review plan link navigate again.
    if (id === "compose" && linkedTab === "week") {
      const url = new URL(window.location.href);
      url.searchParams.delete("tab");
      url.hash = "";
      window.history.replaceState(null, "", url);
    }
    setTab(id);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-between gap-x-1 sm:justify-start sm:gap-x-4" role="tablist" aria-label="Social">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`social-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`social-panel-${id}`}
            className={`min-h-11 min-w-11 border-b-2 text-sm font-medium hover:text-[var(--accent-hover)] sm:px-3 ${tab === id ? "border-[var(--accent)] text-[var(--accent)]" : "border-transparent text-[var(--text-secondary)]"}`}
            onClick={() => selectTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`social-panel-${tab}`} aria-labelledby={`social-tab-${tab}`}>
        {tab === "compose" ? <SocialClient artistId={artistId} canManage={canManage} isOwner={isOwner} initial={workspace} onRefresh={setWorkspace} showAccounts={false} /> : null}
        {tab === "week" && artistId ? <SocialWeeklyPlanCard artistId={artistId} canManage={canManage} part="plan" /> : null}
        {tab === "inbox" && artistId ? <SocialInboxCard artistId={artistId} canManage={canManage} isOwner={isOwner} /> : null}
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
    </div>
  );
}
