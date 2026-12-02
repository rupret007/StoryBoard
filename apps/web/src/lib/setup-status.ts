import type { SetupStatus } from "@storyboard/shared";
import { serverApiFetch, serverBandAccess } from "./api-server";

export async function getSetupStatus() {
  const { artistId, operatorId, role } = await serverBandAccess();
  const status = await serverApiFetch<SetupStatus>("/setup-status", {
    cache: "no-store",
    artistId
  });
  return { ...status, operatorId, role };
}
