import { PageHeader } from "@storyboard/ui";
import { serverBandAccess } from "@/lib/api-server";
import { RehearsalsClient } from "./rehearsals-client";

export default async function RehearsalsPage() {
  const band = await serverBandAccess().catch(() => null);
  return <div className="min-w-0 space-y-4">
    <PageHeader title="Rehearsals" />
    {band ? <RehearsalsClient key={band.artistId} artistId={band.artistId} canManage={band.canManage} />
      : <p role="alert">The band could not be loaded. Reload this page to try again.</p>}
  </div>;
}
