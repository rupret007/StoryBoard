import type { ReactNode } from "react";
import { AskManagerDrawer } from "@/components/ask-manager-drawer";
import { AppSidebar, MobileAppNav } from "@/components/app-sidebar";
import { BandTabBar } from "@/components/band-tab-bar";
import { CommandBar } from "@/components/command-bar";
import { IntegrationStatusStrip } from "@/components/integration-status-strip";
import { ApprovalPreviewSheet } from "@/components/mobile/ApprovalPreviewSheet";
import { CommandPalette } from "@/components/mobile/CommandPalette";
import { MobileChromeGate } from "@/components/mobile/MobileChromeGate";
import { WorkflowNotificationsStrip } from "@/components/workflow-notifications-strip";
import type { ApprovalLifecycleCounts } from "@/lib/types";

export function AppShell({
  children,
  approvalAttention,
  artistId,
  operatorEmail,
  memberships,
  currentArtistId,
  showTeamLink,
  membershipRole = "viewer"
}: {
  children: ReactNode;
  approvalAttention: ApprovalLifecycleCounts | null;
  artistId?: string;
  operatorEmail?: string;
  memberships?: { artistId: string; artistName: string }[];
  currentArtistId?: string | null;
  /** Owners see Team / membership admin */
  showTeamLink?: boolean;
  membershipRole?: string;
}) {
  return (
    <div className="flex min-h-screen">
      <a
        href="#main"
        data-app-chrome
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-lg focus:bg-[var(--accent)] focus:px-4 focus:text-sm focus:font-semibold focus:text-[var(--on-accent)]"
      >
        Skip to content
      </a>
      <MobileChromeGate>
        <CommandPalette
          artistId={artistId ?? null}
          bands={memberships ?? []}
          currentArtistId={currentArtistId ?? null}
          showTeamLink={showTeamLink === true}
        />
        <ApprovalPreviewSheet artistId={artistId ?? null} />
        <AskManagerDrawer artistId={artistId ?? null} membershipRole={membershipRole} />
      </MobileChromeGate>
      <div className="contents" data-app-chrome>
        <AppSidebar
          approvalAttention={approvalAttention}
          {...(operatorEmail ? { operatorEmail } : {})}
          memberships={memberships ?? []}
          currentArtistId={currentArtistId ?? null}
          {...(showTeamLink ? { showTeamLink: true } : {})}
        />
      </div>
      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <div className="contents" data-app-chrome>
          <MobileAppNav
            approvalAttention={approvalAttention}
            {...(operatorEmail ? { operatorEmail } : {})}
            memberships={memberships ?? []}
            currentArtistId={currentArtistId ?? null}
            {...(showTeamLink ? { showTeamLink: true } : {})}
          />
        </div>
        <main id="main" tabIndex={-1} className="relative flex-1 px-4 py-5 pb-[calc(9rem+env(safe-area-inset-bottom))] sm:px-6 sm:py-8 md:px-10 lg:px-12 lg:pb-[calc(9rem+env(safe-area-inset-bottom))]">
          <div className="mx-auto max-w-6xl">{children}</div>
        </main>
        {/* Status strips scroll with the page so the pinned desktop dock stays
            a single compact command row and never covers page forms. */}
        {artistId ? (
          <div data-app-chrome data-testid="workspace-status-strips" className="border-t border-[var(--border)] px-6 py-4 md:px-10 lg:px-12">
            <div className="mx-auto flex max-w-6xl flex-col gap-3">
              <WorkflowNotificationsStrip artistId={artistId} />
              <IntegrationStatusStrip artistId={artistId} canConnectGoogle={showTeamLink === true} />
            </div>
          </div>
        ) : null}
        <div data-app-chrome data-testid="workspace-command-panel" className="z-30 border-t border-[var(--border)] bg-[var(--canvas)]/90 px-6 pt-1 pb-[calc(5rem+env(safe-area-inset-bottom))] backdrop-blur-lg md:px-10 lg:sticky lg:bottom-0 lg:px-12 lg:pb-1">
          <details className="mx-auto max-w-6xl" data-testid="workspace-command-disclosure">
            <summary className="block min-h-11 cursor-pointer list-none py-3 text-sm font-semibold leading-5 text-[var(--text-secondary)] [&::-webkit-details-marker]:hidden">
              Command
            </summary>
            <div className="pb-2">
              <CommandBar {...(artistId ? { artistId } : {})} />
            </div>
          </details>
        </div>
        <BandTabBar />
      </div>
    </div>
  );
}
