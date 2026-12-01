import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { BookingAgentSettings } from "@storyboard/shared";
import { PageHeader } from "@storyboard/ui";
import { BookingAgentClient, type OptOutRow } from "./booking-agent-client";

async function load() {
  const { artistId, isOwner, canManage } = await serverBandAccess();
  const options = { artistId, cache: "no-store" as const };
  const [settings, optOuts] = await Promise.all([
    serverApiFetch<BookingAgentSettings>("/booking-agent/settings", options).catch(() => null),
    serverApiFetch<OptOutRow[]>("/booking-agent/opt-outs", options).catch(() => null)
  ]);
  return { artistId, isOwner, canManage, settings, optOuts };
}

export default async function BookingAgentPage() {
  const data = await load().catch(() => null);
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Booking agent" />
      {data ? <BookingAgentClient key={data.artistId} {...data} /> : <p role="alert">Band access could not be verified. Reload to try again.</p>}
      <p className="text-sm"><a className="underline" href="https://github.com/rupret007/StoryBoard/blob/main/docs/booking-agent.md">Read the booking agent design and safety rules</a></p>
    </div>
  );
}
