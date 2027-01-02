"use client";

import { Activity, useEffect, useState, type MouseEvent } from "react";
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

function socialTab(requestedTab: string | null | undefined): Tab {
  return TABS.find(([id]) => id === requestedTab)?.[0] ?? "compose";
}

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
  const [tab, setTab] = useState<Tab>(pagePicker || connectError || connected ? "connections" : socialTab(requestedTab));

  useEffect(() => {
    function restoreTab() {
      const url = new URL(window.location.href);
      if (url.pathname === "/social") setTab(socialTab(url.searchParams.get("tab")));
    }
    window.addEventListener("popstate", restoreTab);
    return () => window.removeEventListener("popstate", restoreTab);
  }, []);

  function selectTab(id: Tab) {
    const url = new URL(window.location.href);
    if (id === "compose" && url.searchParams.get("tab") === "week") {
      url.searchParams.delete("tab");
      url.hash = "";
      window.history.replaceState(null, "", url);
    }
    setTab(id);
  }

  // Plan links switch panels without reloading the writer’s unfinished post.
  function followPlanLink(event: MouseEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-social-tab]") : null;
    const target = link?.dataset.socialTab;
    if (!link || (target !== "week" && target !== "compose")) return;
    event.preventDefault();
    if (link.href !== window.location.href) window.history.pushState(null, "", link.href);
    setTab(target);
    if (target === "compose") {
      document.getElementById("social-tab-compose")?.focus();
      window.scrollTo(0, 0);
    }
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
      <div role="tabpanel" onClick={followPlanLink} id={`social-panel-${tab}`} aria-labelledby={`social-tab-${tab}`}>
        <Activity mode={tab === "compose" ? "visible" : "hidden"}>
          <SocialClient artistId={artistId} canManage={canManage} isOwner={isOwner} initial={workspace} onRefresh={setWorkspace} showAccounts={false} />
        </Activity>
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
