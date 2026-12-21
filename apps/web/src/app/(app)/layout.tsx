import { OfflineSession } from "@/components/offline-session";
import { AnalyticsIdentity } from "@/components/analytics-identity";
import { ApiUnreachableCard } from "@/components/api-unreachable-card";
import { AppShell } from "@/components/app-shell";
import { ConnectGmailBanner } from "@/components/connect-gmail-banner";
import { GoogleConnectNoticeBanner } from "@/components/google-connect-notice";
import { OnboardingGate } from "@/components/onboarding-gate";
import { SignInGate } from "@/components/sign-in-gate";
import { serverApiFetch, serverSession, type AuthMeResponse } from "@/lib/api-server";
import { classifyAppAuthLoadError } from "@storyboard/shared";
import type { ReactNode } from "react";

export default async function AppLayout({
  children
}: Readonly<{
  children: ReactNode;
}>) {
  let me: AuthMeResponse | null = null;
  let needsSignIn = false;

  try {
    me = await serverSession();
  } catch (e) {
    if (classifyAppAuthLoadError(e) === "sign_in") {
      needsSignIn = true;
    } else {
      return <ApiUnreachableCard />;
    }
  }

  if (needsSignIn || !me) {
    const showDev = process.env.AUTH_DEV_BYPASS === "true";
    return (
      <>
        <OfflineSession scope={null} />
        <SignInGate showDevLogin={showDev} />
      </>
    );
  }

  if (me.memberships.length === 0) {
    const showDev = process.env.AUTH_DEV_BYPASS === "true";
    const eligibility = await serverApiFetch<{ canCreateFirstWorkspace: boolean; signupMode: string }>(
      "/onboarding/eligibility",
      { cache: "no-store" }
    ).catch(() => null);
    return (
      <>
        <OfflineSession scope={null} />
        <OnboardingGate
          showDevHint={showDev}
          requiresCohortCode={eligibility?.signupMode === "allowlist"}
          canCreateFirstWorkspace={eligibility?.canCreateFirstWorkspace === true}
        />
      </>
    );
  }

  const activeMembership = me.memberships.find((m) => m.artistId === me.currentArtistId) ?? me.memberships[0]!;
  const activeArtistId = activeMembership.artistId;
  const showTeamLink = activeMembership.role === "owner";
  const viewer = activeMembership.role === "viewer";

  const shell = !viewer && me.shell?.artistId === activeArtistId ? me.shell : null;
  const memberships = me.memberships.map((m) => ({
    artistId: m.artistId,
    artistName: m.artistName
  }));

  return (
    <AppShell
      key={activeArtistId}
      approvalAttention={shell?.approvalAttention ?? null}
      artistId={activeArtistId}
      {...(me.operator.email ? { operatorEmail: me.operator.email } : {})}
      memberships={memberships}
      currentArtistId={activeArtistId}
      showTeamLink={showTeamLink}
      membershipRole={activeMembership.role}
    >
      <OfflineSession scope={`${me.operator.id}:${activeArtistId}`} />
      <AnalyticsIdentity userId={me.operator.id} isDemo={activeMembership.artistSlug === "demo-band" || me.devLogin === true} />
      {activeMembership.artistSlug === "demo-band" && (
        <aside data-app-chrome aria-label="Demo workspace" className="mb-4 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-primary)]">
          <strong>Demo workspace</strong>{" "}
          <span>Fictional sample data - nothing here is real and nothing is sent</span>
        </aside>
      )}
      <GoogleConnectNoticeBanner />
      {viewer ? null : (
        <ConnectGmailBanner initialStatus={shell?.gmail ?? null} artistId={activeArtistId} artistName={activeMembership.artistName} canConnectBand={showTeamLink} />
      )}
      {children}
    </AppShell>
  );
}
