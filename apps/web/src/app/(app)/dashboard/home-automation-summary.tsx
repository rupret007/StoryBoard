import { automationChannels, automationChannelCopy, automationTopBannerCopy, bandAutomationSettingsSchema, describeAutomationState, type HomeAutomationSummary } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";

export function AutomationSummary({ data, isOwner }: { data: HomeAutomationSummary | null; isOwner: boolean }) {
  const state = data?.today && automationChannels.every((channel) => {
    const count = data.today[channel];
    return Number.isSafeInteger(count) && count >= 0;
  }) && typeof data.inQuietHours === "boolean" && bandAutomationSettingsSchema.safeParse(data.settings).success
    ? describeAutomationState(data) : null;
  const paused = state?.top === "paused";
  return (
    <section id="home-automation" aria-labelledby="home-automation-heading" className="scroll-mt-20">
      <SurfaceCard padding="sm">
        <h2 id="home-automation-heading" className="text-lg font-semibold">
          {paused ? automationTopBannerCopy(state).title : "Automation"}
        </h2>
        {state ? (
          <dl className="divide-y divide-[var(--border)] text-sm">
            {state.channels.map(({ channel, label }) => (
              <div key={channel} className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--text-secondary)]">{automationChannelCopy[channel].label}</dt>
                <dd className="text-right font-medium">{paused ? "Paused" : label}</dd>
              </div>
            ))}
          </dl>
        ) : <p role="status">Automation status unavailable</p>}
        {state && isOwner && data?.canEdit && (
          <Link className="sb-btn-secondary mt-2 min-h-11" href="/settings#controlled-automation">
            {paused ? "Review automation" : "Manage automation"}
          </Link>
        )}
      </SurfaceCard>
    </section>
  );
}
