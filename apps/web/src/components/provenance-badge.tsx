import { resolveRecordProvenance, type ProvenanceInput, type RecordProvenance } from "@storyboard/shared";
import { ExternalLink } from "lucide-react";
import Link from "next/link";

/** Same classes as `Badge variant="warning"` in `@storyboard/ui`, kept local so this stays loadable everywhere. */
const SAMPLE_BADGE_CLASS = "inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-semibold text-amber-200";
const LINK_CLASS = "inline-flex min-h-11 items-center gap-1 font-medium text-[var(--accent)] underline";

/**
 * "Is this real, and where did it come from?" for one card.
 * Sample records get an unmistakable Sample data badge. Every card names its
 * source and either links to it or says plainly why there is no link.
 */
export function ProvenanceBadge({
  provenance,
  input,
  className = ""
}: {
  provenance?: RecordProvenance | null;
  input?: ProvenanceInput;
  className?: string;
}) {
  const view = provenance ?? resolveRecordProvenance(input ?? {});
  return (
    <div data-provenance className={`mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere] ${className}`}>
      {view.isSample ? <SampleDataBadge reason={view.sampleReason} label={view.sampleBadgeLabel} /> : null}
      <span data-provenance-source>
        <span className="text-[var(--text-muted)]">Source:</span> {view.sourceLabel}
      </span>
      {view.actionHref ? (
        view.isExternal ? (
          <a href={view.actionHref} target="_blank" rel="noopener noreferrer" className={LINK_CLASS} data-provenance-link="external">
            {view.actionLabel ?? "Open source"}
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : (
          <Link href={view.actionHref} className={LINK_CLASS} data-provenance-link="internal">
            {view.actionLabel ?? "Open source"}
          </Link>
        )
      ) : (
        <span data-provenance-no-link className="text-[var(--text-muted)]">{view.noLinkExplanation ?? "No link saved for this record"}</span>
      )}
    </div>
  );
}

/** The amber Sample data badge with its plain-English reason beside it. */
export function SampleDataBadge({ reason, label }: { reason: string | null; label?: string | null }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" data-sample-badge>
      <span className={SAMPLE_BADGE_CLASS} title={reason ?? "Example record, not real booking activity"}>{label ?? "Sample data"}</span>
      {reason ? <span className="text-amber-200">{reason}</span> : null}
    </span>
  );
}
