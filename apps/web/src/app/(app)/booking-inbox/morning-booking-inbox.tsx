import Link from "next/link";
import type { ReactNode } from "react";
import { SurfaceCard } from "@storyboard/ui";
import type { ApprovalWorkQueue } from "@/lib/types";
import type { HoldList } from "../booking/holds-panel";
import type { ReplyTriage } from "./reply-triage-panel";

const PREVIEW_LIMIT = 2;

type MorningRow = {
  id: string;
  title: string;
  href: string;
  nextStep: string;
  detail?: ReactNode;
};

function MorningSection({ id, heading, rows, hiddenCount = 0, empty, moreHref, singular, plural }: {
  id: string;
  heading: string;
  rows: MorningRow[] | null;
  hiddenCount?: number;
  empty: string;
  moreHref: string;
  singular: string;
  plural: string;
}) {
  const preview = rows?.slice(0, PREVIEW_LIMIT) ?? [];
  const remaining = (rows?.length ?? 0) - preview.length + hiddenCount;

  return (
    <section aria-labelledby={id} className="min-w-0">
      <h3 id={id} className="text-sm font-semibold">{heading}</h3>
      {rows === null ? (
        <p role="alert" className="mt-1 text-sm text-amber-100">{heading} could not be loaded. Reload to try again.</p>
      ) : (
        <>
          {preview.length ? (
            <ul className="mt-1 divide-y divide-[var(--border-subtle)]">
              {preview.map((row) => (
                <li key={row.id}>
                  <Link href={row.href} prefetch={false} className="flex min-h-11 flex-col justify-center py-1 text-sm wrap-anywhere">
                    <span className="font-medium text-[var(--accent)] underline">{row.title}</span>
                    {row.detail ? <span className="truncate text-[var(--text-secondary)]">{row.detail}</span> : null}
                    <span className="text-[var(--text-secondary)]">{row.nextStep}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : remaining === 0 ? (
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{empty}</p>
          ) : null}
          {remaining > 0 ? (
            <Link href={moreHref} prefetch={false} className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline">
              {`${remaining} more ${remaining === 1 ? singular : plural}`}
            </Link>
          ) : null}
        </>
      )}
    </section>
  );
}

export function MorningBookingInbox({ triage, approvals, holds }: {
  triage: Pick<ReplyTriage, "needsYou" | "hiddenCount"> | null;
  approvals: Pick<ApprovalWorkQueue, "pendingDecision" | "counts"> | null;
  holds: HoldList | null;
}) {
  const replyRows = triage?.needsYou.map((reply) => ({
    id: `${reply.source}:${reply.id}`,
    title: reply.from,
    detail: reply.subject?.trim(),
    href: `#triage-${reply.source}-${encodeURIComponent(reply.id)}`,
    nextStep: reply.nextStep
  })) ?? null;
  const approvalRows = approvals?.pendingDecision.map((approval) => ({
    id: approval.id,
    title: approval.title,
    href: `/approvals#approval-${encodeURIComponent(approval.id)}`,
    nextStep: "Review approval"
  })) ?? null;
  const holdRows = holds?.holds.flatMap((hold) => {
    if (hold.state !== "expiring" || !hold.expiresOn) return [];
    return [{
      id: hold.id,
      title: hold.title,
      href: `/booking#hold-${encodeURIComponent(hold.id)}`,
      nextStep: "Decide whether to confirm or release.",
      detail: hold.expiresOn === holds.today ? "Ends today" : <>Ends <time dateTime={hold.expiresOn}>{hold.expiresOn}</time></>
    }];
  }) ?? null;
  const hiddenApprovals = approvals ? Math.max(0, approvals.counts.pendingDecision - approvals.pendingDecision.length) : 0;

  return (
    <SurfaceCard padding="sm">
      <section aria-labelledby="morning-booking-heading">
        <h2 id="morning-booking-heading" className="text-lg font-semibold">Morning booking inbox</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          <MorningSection id="morning-replies" heading="Replies needing you" rows={replyRows} hiddenCount={triage?.hiddenCount ?? 0}
            empty="No replies need you." moreHref="#needs-you" singular="reply" plural="replies" />
          <MorningSection id="morning-approvals" heading="Approvals waiting" rows={approvalRows} hiddenCount={hiddenApprovals}
            empty="No approvals waiting." moreHref={approvalRows?.length ? "/approvals#pending-decisions" : "/approvals"} singular="approval" plural="approvals" />
          <MorningSection id="morning-holds" heading="Expiring holds" rows={holdRows}
            empty="No expiring holds." moreHref="/booking#holds" singular="hold" plural="holds" />
        </div>
      </section>
    </SurfaceCard>
  );
}
