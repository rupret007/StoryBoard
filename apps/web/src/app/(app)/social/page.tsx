import { PageHeader } from "@storyboard/ui";
import { ControlledAutomationLink } from "@/components/controlled-automation-card";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { SocialHub } from "./social-hub";
import type { SocialWorkspace } from "./social-client";

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function SocialPage({
  searchParams
}: {
  searchParams: Promise<{ connected?: string | string[]; connectError?: string | string[]; pagePicker?: string | string[]; tab?: string | string[] }>;
}) {
  const query = await searchParams;
  let workspace: SocialWorkspace | null = null;
  let artistId: string | null = null;
  let canManage = false;
  let isOwner = false;
  let loadError = "";
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    canManage = access.canManage;
    isOwner = access.isOwner;
    workspace = await serverApiFetch<SocialWorkspace>("/social", {
      cache: "no-store",
      artistId
    });
  } catch {
    loadError =
      "Social could not be loaded. Reload to verify your band and posting status.";
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Social"
        description="Prepare posts and check results by platform. Comment replies are simulated. Eligible posts can publish on connected accounts with live publishing enabled. Approve first is the default."
        actions={<ControlledAutomationLink />}
      />
      {loadError ? (
        <p role="alert" className="text-sm text-rose-200">
          {loadError}
        </p>
      ) : (
        <SocialHub
          key={artistId}
          artistId={artistId}
          canManage={canManage}
          isOwner={isOwner}
          initial={workspace}
          connected={one(query.connected)}
          connectError={one(query.connectError)}
          pagePicker={one(query.pagePicker)}
          tab={one(query.tab)}
        />
      )}
    </div>
  );
}
