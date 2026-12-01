import type { SetupStatus } from "@storyboard/shared";
import { serverApiFetch, serverBandAccess } from "./api-server";

export async function getSetupStatus() {
  const { artistId } = await serverBandAccess();
  return serverApiFetch<SetupStatus>("/setup-status", {
    cache: "no-store",
    artistId
  });
}
