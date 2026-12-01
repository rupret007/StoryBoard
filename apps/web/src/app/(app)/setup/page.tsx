import { getSetupStatus } from "@/lib/setup-status";
import { APP_NAV_LABELS, type SetupStatus, type SetupStepId } from "@storyboard/shared";
import { Badge, PageHeader, SurfaceCard } from "@storyboard/ui";
import { ArrowRight, Check, Circle } from "lucide-react";
import Link from "next/link";

const stepActions: Record<SetupStepId, {
  role: "owner" | "member";
  edit: string;
  view?: { label: string; href?: string };
}> = {
  profile: { role: "member", edit: "Edit booking profile", view: { label: "View booking profile" } },
  members: { role: "member", edit: "Open lineup setup", view: { label: "View Manager" } },
  press_kit: { role: "member", edit: "Edit press kit fields", view: { label: "View press kit fields" } },
  venues: { role: "member", edit: "Open venues", view: { label: "View venues", href: "/venues" } },
  templates: { role: "owner", edit: "Edit pitch template", view: { label: "View pitch campaigns", href: "/booking-campaigns" } },
  first_campaign: { role: "member", edit: "Open campaign drafts", view: { label: "View pitch campaigns", href: "/booking-campaigns" } },
  team: { role: "owner", edit: "Manage invites" }
};

function SetupStepCard({ step, isNext = false, access }: {
  step: SetupStatus["steps"][number];
  isNext?: boolean;
  access: { canManage: boolean; isOwner: boolean };
}) {
  const action = stepActions[step.id];
  const ownerOnly = action.role === "owner";
  const canEdit = ownerOnly ? access.isOwner : access.canManage;
  const link = step.id === "press_kit" && step.done
    ? { label: "Preview press kit", href: step.href }
    : canEdit
      ? { label: action.edit, href: step.href }
      : action.view && { label: action.view.label, href: action.view.href ?? step.href };
  const Icon = step.done ? Check : Circle;
  const Heading = step.id === "team" ? "h3" : "h2";

  return (
    <SurfaceCard className={isNext ? "border-[var(--accent)]/50 bg-[var(--accent-muted)]" : ""}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Icon className={step.done ? "h-4 w-4 text-emerald-300" : "h-4 w-4 text-[var(--text-muted)]"} aria-hidden />
            <Heading className="text-sm font-semibold">{step.title}</Heading>
            <Badge variant={step.done ? "success" : isNext ? "accent" : "neutral"}>
              {step.done ? "Complete" : isNext ? "Next step" : "To do"}
            </Badge>
          </div>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            {ownerOnly ? "Only an owner can complete this step." : "An owner or member can complete this step."}
            {step.done || canEdit ? ` ${step.detail}` : null}
          </p>
        </div>
        {link ? (
          <Link href={link.href} className={`${isNext && canEdit ? "sb-btn-primary" : "sb-btn-secondary"} min-h-11 self-start sm:shrink-0 sm:self-center`}>
            {link.label} <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        ) : null}
      </div>
    </SurfaceCard>
  );
}

export default async function SetupPage() {
  const status = await getSetupStatus().catch(() => null);
  const invite = status?.steps.find((step) => step.id === "team");

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title="Get booking-ready"
        description="Set up your band for its first batch of booking pitches."
        actions={<Link href="/help/glossary" className="sb-btn-secondary min-h-11">{APP_NAV_LABELS["/help/glossary"]}</Link>}
      />
      {status ? (
        <>
          <SurfaceCard padding="sm">
            <label htmlFor="setup-progress" className="text-sm font-medium">
              {status.completed} of {status.total} required steps complete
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
                  ? `If your campaign has no ready recipients, qualify a prospect in ${APP_NAV_LABELS["/prospects"]}, add them to the campaign, and link a contact with an email before preparing pitches.`
                  : `An owner or member can qualify a prospect in ${APP_NAV_LABELS["/prospects"]}, add them to the campaign, and link a contact with an email before preparing pitches.`}
              </p>
              <Link href="/booking-campaigns" className="sb-btn-primary mt-4 min-h-11">
                Open pitch campaigns <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </SurfaceCard>
          ) : null}
          <ol className="space-y-3">
            {status.steps.filter((step) => step.id !== "team").map((step) => (
              <li key={step.id} aria-current={step.id === status.nextStepId ? "step" : undefined}>
                <SetupStepCard step={step} isNext={step.id === status.nextStepId} access={status} />
              </li>
            ))}
          </ol>
          {invite ? (
            <section aria-labelledby="setup-optional" className="space-y-3">
              <h2 id="setup-optional" className="text-sm font-semibold">Optional setup</h2>
              <SetupStepCard step={invite} access={status} />
            </section>
          ) : null}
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
