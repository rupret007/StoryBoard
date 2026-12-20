import type { SetupStatus } from "@storyboard/shared";
import { serverApiFetch, serverBandAccess } from "./api-server";

export async function getSetupStatus(access?: Awaited<ReturnType<typeof serverBandAccess>>) {
  const { artistId, operatorId, role } = access ?? await serverBandAccess();
  const status = await serverApiFetch<SetupStatus>("/setup-status", {
    cache: "no-store",
    artistId
  });
  return { ...status, operatorId, role };
}
