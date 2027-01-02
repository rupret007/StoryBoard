import Link from "next/link";
import type { NextShowReadinessModel, ReadinessTone } from "@storyboard/shared";

const TONE: Record<ReadinessTone, string> = {
  ready: "border-[var(--success)] text-[var(--success)]",
  attention: "border-[var(--warning)] text-[var(--warning)]",
  unknown: "border-[var(--border-strong)] text-[var(--text-muted)]"
};

const pillClass = "inline-flex min-h-[44px] min-w-0 max-w-full items-center rounded-full border bg-[var(--surface-subtle)] px-3 text-sm font-medium [overflow-wrap:anywhere]";
const ctaClass = "sb-btn-secondary inline-flex min-h-[44px] min-w-0 max-w-full items-center whitespace-normal";

export function NextShowEmpty() {
  return (
    <div data-testid="next-show-empty" className="flex flex-wrap gap-2 py-3">
      <Link href="/operations?tab=events#ops-add-event" className={ctaClass}>Add a show</Link>
      <Link href="/operations" className={ctaClass}>Open Shows</Link>
    </div>
  );
}

export function NextShowReadiness({ model, showTitle = true }: { model: NextShowReadinessModel; showTitle?: boolean }) {
  return (
    <section
      aria-label="Next show readiness"
      data-testid="next-show-readiness"
      className="min-w-0 max-w-full pb-3"
    >
      {showTitle && model.title ? (
        <h3 className="pt-2 text-sm font-semibold wrap-anywhere">{model.title}</h3>
      ) : null}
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
