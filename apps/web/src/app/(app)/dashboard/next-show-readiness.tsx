import Link from "next/link";
import { formatRecordedShowTime, type NextShowReadinessModel, type ReadinessTone } from "@storyboard/shared";

const TONE: Record<ReadinessTone, string> = {
  ready: "border-[var(--success)] text-[var(--success)]",
  attention: "border-[var(--warning)] text-[var(--warning)]",
  unknown: "border-[var(--border-strong)] text-[var(--text-muted)]"
};

const pillClass = "inline-flex min-h-[44px] min-w-0 max-w-full items-center rounded-full border bg-[var(--surface-subtle)] px-3 text-sm font-medium [overflow-wrap:anywhere]";
const ctaClass = "sb-btn-secondary inline-flex min-h-[44px] min-w-0 max-w-full items-center whitespace-normal";

export function NextShowEmpty({ planRehearsal }: { planRehearsal: boolean }) {
  return (
    <section
      aria-labelledby="next-show-empty-heading"
      data-testid="next-show-empty"
      className="min-w-0 max-w-full rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] p-4"
    >
      <h2 id="next-show-empty-heading" className="text-sm font-semibold text-[var(--text-primary)]">Next show</h2>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">No upcoming show is ready to open.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href="/operations?tab=events#ops-add-event" className={ctaClass}>Add a show</Link>
        <Link href="/operations" className={ctaClass}>Open Shows</Link>
        {planRehearsal ? <Link href="/rehearsals" className={ctaClass}>Plan a rehearsal</Link> : null}
      </div>
    </section>
  );
}

export function NextShowReadiness({ model }: { model: NextShowReadinessModel }) {
  return (
    <section
      aria-label="Next show readiness"
      data-testid="next-show-readiness"
      className="min-w-0 max-w-full rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] p-4"
    >
      <h2 className="text-sm font-semibold text-[var(--text-primary)]">Next show</h2>
      {model.title ? (
        <p className="mt-1 min-w-0 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{model.title}</p>
      ) : null}
      <p data-testid="next-show-readiness-when" className="mt-1 min-w-0 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
        {formatRecordedShowTime(model.startsAt, model.timezone)}
      </p>
      <p data-testid="next-show-readiness-venue" className="mt-1 min-w-0 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
        {model.venueName ?? "Venue not recorded"}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {model.pills.map((pill) => {
          const className = `${pillClass} ${TONE[pill.tone]}`;
          return pill.href ? (
            <Link
              key={pill.id}
              href={pill.href}
              aria-label={pill.ariaLabel}
              data-testid={`next-show-readiness-${pill.id}`}
              data-tone={pill.tone}
              className={className}
            >
              {pill.label}
            </Link>
          ) : (
            <span
              key={pill.id}
              aria-label={pill.ariaLabel}
              data-testid={`next-show-readiness-${pill.id}`}
              data-tone={pill.tone}
              className={className}
            >
              {pill.label}
            </span>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href={model.showDayHref} className={ctaClass} data-testid="next-show-readiness-show-day">
          Show Day
        </Link>
        {model.stageHref ? (
          <Link href={model.stageHref} className={ctaClass} data-testid="next-show-readiness-stage">
            Stage Mode
          </Link>
        ) : null}
      </div>
    </section>
  );
}
