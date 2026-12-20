import { serverBandAccess } from "@/lib/api-server";
import { StageClient } from "./stage-client";

export default async function StagePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await serverBandAccess().catch(() => null);
  const artistId = access?.artistId ?? null;
  const scope = access ? `${access.operatorId}:${artistId}` : null;
  return <StageClient key={`${artistId}:${id}`} artistId={artistId} id={id} scope={scope} />;
}
