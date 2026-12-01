import { getSetupStatus } from "@/lib/setup-status";
import type { SetupStepId } from "@storyboard/shared";
import { Badge, PageHeader, SurfaceCard } from "@storyboard/ui";
import { ArrowRight, Check, Circle } from "lucide-react";
import Link from "next/link";

const stepActions: Record<SetupStepId, string> = {
  profile: "Open booking profile",
  members: "Open Manager",
  press_kit: "Open press kit fields",
  venues: "Open venues",
  templates: "Open pitch template",
  first_campaign: "Open campaign drafts",
  team: "Open Team"
};

const readOnlySteps: Partial<Record<SetupStepId, { href: string; detail: string }>> = {
  venues: { href: "/venues", detail: "An owner or member can add venues." },
  first_campaign: { href: "/booking-campaigns", detail: "An owner or member can create a draft campaign." }
};

export default async function SetupPage() {
  const status = await getSetupStatus().catch(() => null);

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title="Get booking-ready"
        description="Set up your band for its first batch of booking pitches."
      />
      {status ? (
        <>
          <SurfaceCard padding="sm">
            <label htmlFor="setup-progress" className="text-sm font-medium">
              {status.completed} of {status.total} steps complete
            </label>
            <progress
              id="setup-progress"
              value={status.completed}
              max={status.total}
              className="mt-2 block h-2 w-full overflow-hidden rounded-full accent-[var(--accent)] [&::-webkit-progress-bar]:bg-[var(--surface-2)] [&::-webkit-progress-value]:bg-[var(--accent)]"
            />
          </SurfaceCard>
          {status.nextStepId === null ? (
            <SurfaceCard className="border-[var(--accent)]/50 bg-[var(--accent-muted)]">
              <h2 className="text-lg font-semibold">Setup complete</h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                {status.canManage
                  ? "If your campaign has no ready recipients, qualify a prospect in Find shows, add them to the campaign, and link a contact with an email before preparing pitches."
                  : "An owner or member can qualify a prospect in Find shows, add them to the campaign, and link a contact with an email before preparing pitches."}
              </p>
              <Link href="/booking-campaigns" className="sb-btn-primary mt-4 min-h-11">
                Open pitch campaigns <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </SurfaceCard>
          ) : null}
          <ol className="space-y-3">
            {status.steps.map((step) => {
              const isNext = step.id === status.nextStepId;
              const Icon = step.done ? Check : Circle;
              const readOnlyStep = status.canManage ? undefined : readOnlySteps[step.id];
              return (
                <li key={step.id} aria-current={isNext ? "step" : undefined}>
                  <SurfaceCard className={isNext ? "border-[var(--accent)]/50 bg-[var(--accent-muted)]" : ""}>
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Icon className={step.done ? "h-4 w-4 text-emerald-300" : "h-4 w-4 text-[var(--text-muted)]"} aria-hidden />
                          <h2 className="text-sm font-semibold">{step.title}</h2>
                          <Badge variant={step.done ? "success" : isNext ? "accent" : "neutral"}>
                            {step.done ? "Complete" : isNext ? "Next step" : "To do"}
                          </Badge>
                          {step.id === "team" ? <Badge>Optional</Badge> : null}
                        </div>
                        <p className="mt-2 text-sm text-[var(--text-secondary)]">
                          {step.done ? step.detail : readOnlyStep?.detail ?? step.detail}
                        </p>
                      </div>
                      <Link href={readOnlyStep?.href ?? step.href} className={`${isNext ? "sb-btn-primary" : "sb-btn-secondary"} min-h-11 self-start sm:shrink-0 sm:self-center`}>
                        {stepActions[step.id]} <ArrowRight className="h-4 w-4" aria-hidden />
                      </Link>
                    </div>
                  </SurfaceCard>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <SurfaceCard>
          <p role="alert" className="text-sm text-[var(--text-secondary)]">
            Setup progress could not be loaded. Refresh this page to try again.
          </p>
        </SurfaceCard>
      )}
    </div>
  );
}
