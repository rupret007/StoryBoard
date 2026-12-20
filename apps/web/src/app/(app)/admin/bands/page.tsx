import { PageHeader } from "@storyboard/ui";
import { ApiHttpError, serverApiFetch } from "@/lib/api-server";
import { BandsAdminClient, type AdminBandRow } from "./bands-admin-client";

export default async function AdminBandsPage() {
  let bands: AdminBandRow[];
  try {
    const result = await serverApiFetch<{ bands: AdminBandRow[] }>("/admin/bands", { cache: "no-store" });
    bands = result.bands.map((band) => ({
      id: band.id,
      slug: band.slug,
      name: band.name,
      plan: band.plan,
      usage: {
        aiCalls: band.usage.aiCalls,
        inputTokens: band.usage.inputTokens,
        outputTokens: band.usage.outputTokens
      },
      failedJobsCount: band.failedJobsCount,
      connectionHealth: {
        status: band.connectionHealth.status,
        connections: band.connectionHealth.connections,
        unhealthy: band.connectionHealth.unhealthy
      },
      aiDisabled: band.aiDisabled,
      jobsPaused: band.jobsPaused,
      integrationsPaused: band.integrationsPaused,
      killSwitchReason: band.killSwitchReason,
      killSwitchUpdatedAt: band.killSwitchUpdatedAt
    }));
  } catch (error) {
    const denied = error instanceof ApiHttpError && [401, 403].includes(error.status);
    return (
      <p role="alert">
        {denied ? "Platform admin access required." : "Could not load the band console. Reload to try again."}
      </p>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Band operations"
        description="Operational metadata and per-band kill switches. Band content stays out of this console."
      />
      <BandsAdminClient initial={bands} />
    </div>
  );
}
