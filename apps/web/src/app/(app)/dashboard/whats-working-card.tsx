import type { FunnelGroup, FunnelStep, WhatsWorking } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";

/** `GET /manager/today/whats-working` for one band. `artistId` must match the band the page asked about. */
export type WhatsWorkingView = WhatsWorking & { artistId: string; timezone: string; generatedAt: string; truncated: boolean };

const STANDOUT = {
  above: { label: "Better than your other pitches", variant: "success" },
  below: { label: "Below your other pitches", variant: "warning" }
} as const;

function StepRow({ step, strong = false }: { step: FunnelStep; strong?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3" data-testid="whats-working-step">
      <dt className={`text-[var(--text-secondary)] ${strong ? "font-medium" : ""}`}>{step.label}</dt>
      <dd className={`tabular-nums wrap-anywhere ${step.enough ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"} ${strong ? "font-semibold" : ""}`}>{step.value}</dd>
    </div>
  );
}

function GroupCard({ group }: { group: FunnelGroup }) {
  const standout = group.standout ? STANDOUT[group.standout] : null;
  return (
    <li className="min-w-0 rounded-lg border border-[var(--border)] p-3" data-testid="whats-working-group">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{group.heading}</h3>
        {standout ? <Badge variant={standout.variant}>{standout.label}</Badge> : null}
      </div>
      <dl className="mt-2 space-y-1.5 text-sm">
        {group.steps.map((step) => <StepRow key={step.key} step={step} />)}
        <StepRow step={group.pitchToShow} strong />
      </dl>
    </li>
  );
}

function TimingRow({ group }: { group: FunnelGroup }) {
  const reply = group.steps[0];
  if (!reply) return null;
  return (
    <li className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3" data-testid="whats-working-timing">
      <span className="text-[var(--text-secondary)] wrap-anywhere">{`${group.label}: got a reply`}</span>
      <span className="tabular-nums wrap-anywhere">{reply.value}</span>
    </li>
  );
}

/**
 * What's working: how far past pitches got, by venue type, with counts and
 * 95% ranges. Read-only insight. It has no buttons and no links, and it never
 * proposes, prepares or sends anything.
 */
export function WhatsWorkingCard({ snapshot, loadError }: { snapshot: WhatsWorkingView | null; loadError: boolean }) {
  if (loadError || !snapshot) {
    return (
      <SurfaceCard>
        <section aria-labelledby="whats-working-heading" data-testid="whats-working">
          <h2 id="whats-working-heading" className="text-lg font-semibold">What&apos;s working</h2>
          <p role="alert" className="mt-2 text-sm text-amber-100">
            Past pitch results could not be loaded. Refresh to try again; a missing card does not mean nothing is working.
          </p>
        </section>
      </SurfaceCard>
    );
  }
  const enough = snapshot.overall.pitchToShow.enough;
  const timing = [...snapshot.bySendDay, ...snapshot.bySendTime];
  return (
    <SurfaceCard>
      <section aria-labelledby="whats-working-heading" data-testid="whats-working">
        <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--accent)]">Past pitches</p>
        <h2 id="whats-working-heading" className="text-lg font-semibold">What&apos;s working</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere" data-testid="whats-working-summary">{snapshot.summary}</p>
        {enough ? (
          <>
            {/* All pitches first as the baseline. Each venue type is compared with the pitches outside it. */}
            <ul className="mt-4 space-y-3" aria-label="All pitches, then by venue type" data-testid="whats-working-venue-types">
              <GroupCard group={snapshot.overall} />
              {snapshot.byVenueType.map((group) => <GroupCard key={group.key} group={group} />)}
            </ul>
            <details className="mt-4 min-w-0" data-testid="whats-working-timing-details">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">By send day and time</summary>
              {timing.length ? (
                <ul className="mt-1 space-y-1.5 text-sm">{timing.map((group) => <TimingRow key={`${group.dimension}:${group.key}`} group={group} />)}</ul>
              ) : null}
              <p className="mt-2 text-xs text-[var(--text-muted)]">{`${snapshot.timingNote} Times are read in ${snapshot.timezone}.`}</p>
            </details>
          </>
        ) : null}
        {snapshot.truncated ? <p className="mt-3 text-xs text-amber-100">Only the newest 5,000 pitches were read.</p> : null}
        {enough && snapshot.impliedNote ? <p className="mt-3 text-xs text-[var(--text-muted)] wrap-anywhere" data-testid="whats-working-implied">{snapshot.impliedNote}</p> : null}
        <p className="mt-3 text-xs text-[var(--text-muted)]" data-testid="whats-working-note">{snapshot.note}</p>
      </section>
    </SurfaceCard>
  );
}
