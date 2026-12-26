import { VisibleBandProvider } from "@/components/visible-band";
import type { ReactNode } from "react";
import { sentryReleaseName } from "@storyboard/shared";
import pkg from "../../package.json";
import { AskManagerDrawer } from "@/components/ask-manager-drawer";
import { AppSidebar, MobileAppNav } from "@/components/app-sidebar";
import { BandTabBar } from "@/components/band-tab-bar";
import { ApprovalPreviewSheet } from "@/components/mobile/ApprovalPreviewSheet";
import { CommandPalette } from "@/components/mobile/CommandPalette";
import { MobileChromeGate } from "@/components/mobile/MobileChromeGate";
import { ReportProblem } from "@/components/report-problem";
import type { ApprovalLifecycleCounts } from "@/lib/types";

/** The build id when one is baked in, otherwise the web app's package version. */
const appVersion = sentryReleaseName(process.env.NEXT_PUBLIC_SENTRY_RELEASE) ?? pkg.version;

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
          canAsk={Boolean(artistId) && (membershipRole === "owner" || membershipRole === "member")}
          bands={memberships ?? []}
          currentArtistId={currentArtistId ?? null}
          showTeamLink={showTeamLink === true}
        />
        <ApprovalPreviewSheet artistId={artistId ?? null} />
        <AskManagerDrawer key={artistId ?? "unverified"} artistId={artistId ?? null} membershipRole={membershipRole} />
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
        <main id="main" tabIndex={-1} className="relative flex-1 px-4 py-5 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:px-6 sm:pt-8 md:px-10 lg:px-12 lg:pb-10">
          <div className="mx-auto max-w-6xl">
            <VisibleBandProvider artistId={currentArtistId ?? null}>{children}</VisibleBandProvider>
          </div>
          <div data-app-chrome className="mx-auto mt-8 max-w-6xl">
            <ReportProblem version={appVersion} />
          </div>
        </main>
        <BandTabBar />
      </div>
    </div>
  );
}
