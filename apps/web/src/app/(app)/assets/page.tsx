import { PageHeader } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { BandFile } from "./asset-links";
import { AssetsClient } from "./assets-client";

export default async function AssetsPage() {
  const { artistId, canManage } = await serverBandAccess();
  const files = await serverApiFetch<BandFile[]>("/assets", { artistId, cache: "no-store" }).catch(() => null);
  return <div className="min-w-0 space-y-6">
    <PageHeader title="Files" />
    <AssetsClient key={artistId} artistId={artistId} canManage={canManage} initialFiles={files} />
  </div>;
}
