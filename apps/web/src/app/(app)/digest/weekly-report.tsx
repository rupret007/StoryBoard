import Link from "next/link";
import { SurfaceCard } from "@storyboard/ui";
import { WeeklyReportEmail } from "./weekly-report-email";
import type { CombinedWeeklyReport, WeeklyManagerReport, WeeklyReportLink } from "@storyboard/shared";

const REPLY_LABELS: Record<string, string> = {
  interested: "interested",
  offer: "offer",
  needs_info: "needs info",
  decline: "decline",
  out_of_office: "out of office",
  unknown: "unclear"
};

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border)] py-1 last:border-b-0">
      <dt className="text-sm text-[var(--text-secondary)]">{label}</dt>
      <dd className="text-sm font-medium tabular-nums text-[var(--text-primary)]">{value}</dd>
    </div>
  );
}

function Links({ title, empty, rows }: { title: string; empty: string; rows: WeeklyReportLink[] }) {
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-medium text-[var(--text-primary)]">{title}</h3>
      {rows.length ? (
        <ul className="space-y-1 text-sm">
          {rows.map((row) => (
            <li key={row.id} className="break-words">
              <Link href={row.href} className="inline-block min-h-6 min-w-6 max-w-full align-top underline">{row.title}</Link>
              {row.detail ? <span className="block text-[var(--text-secondary)]">{row.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-[var(--text-secondary)]">{empty}</p>
      )}
    </section>
  );
}

export function WeeklyReport({
  report,
  combined,
  artistId
}: {
  report: WeeklyManagerReport;
  combined: CombinedWeeklyReport | null;
  artistId: string;
}) {
  const replies = Object.entries(report.counts.replies);
  return (
    <div className="space-y-4" data-testid="weekly-report">
      <SurfaceCard elevated>
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Weekly report</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            {report.weekStart} to {report.weekEnd} · {report.artistName}
            {report.summarySource === "manager_ai" ? " · one-paragraph summary from Manager AI" : ""}
          </p>
          <p className="text-sm leading-relaxed text-[var(--text-primary)]">{report.summary}</p>
          {report.canEmailDraft ? (
            <WeeklyReportEmail artistId={artistId} />
          ) : null}
        </section>
      </SurfaceCard>

      <SurfaceCard elevated>
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">What I did this week</h2>
          <dl>
            <Count label="Pitches sent" value={report.counts.pitchesSent} />
            {replies.map(([intent, value]) => (
              <Count key={intent} label={`Replies · ${REPLY_LABELS[intent] ?? intent}`} value={value} />
            ))}
            <Count label="Holds placed" value={report.counts.holdsPlaced} />
            <Count label="Holds expiring" value={report.counts.holdsExpiring} />
            <Count label="Holds lapsed" value={report.counts.holdsLapsed} />
            <Count label="Offers" value={report.counts.offers} />
            <Count label="Confirmed shows" value={report.counts.confirmedShows} />
            <Count label="Follow-ups prepared" value={report.counts.followUpsPrepared} />
            <Count label="Approvals waiting" value={report.counts.approvalsWaiting} />
            <Count label="Deals accepted" value={report.counts.dealsAccepted} />
            <Count label="Settlements finalized" value={report.counts.settlementsFinalized} />
            <Count label="Unpaid member shares" value={report.counts.unpaidMemberShares} />
          </dl>
        </section>
      </SurfaceCard>

      <SurfaceCard elevated>
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">3 things that need you</h2>
          {report.needsYou.length ? (
            <ol className="space-y-2 text-sm">
              {report.needsYou.map((item) => (
                <li key={item.key} className="break-words">
                  <Link href={item.href} className="underline">{item.title}</Link>
                  <span className="text-[var(--text-secondary)]"> - {item.detail}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-[var(--text-secondary)]">Nothing waiting on you.</p>
          )}
        </section>
      </SurfaceCard>

      <SurfaceCard elevated>
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">What to stop doing</h2>
          {report.stopDoing.length ? (
            <ul className="space-y-2 text-sm">
              {report.stopDoing.map((row) => (
                <li key={`${row.venueName}-${row.rePitchOn}`} className="break-words">
                  <Link href={row.href} className="underline">{row.venueName}</Link>
                  <span className="text-[var(--text-secondary)]"> - {row.detail}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--text-secondary)]">No venues finished the full follow-up cadence without a reply.</p>
          )}
        </section>
      </SurfaceCard>

      <SurfaceCard>
        <div className="grid gap-4 sm:grid-cols-2">
          <Links title="Pitches sent" empty="No pitches sent this week." rows={report.lists.pitchesSent} />
          <Links title="Replies" empty="No replies this week." rows={report.lists.replies} />
          <Links title="Holds placed" empty="No new holds this week." rows={report.lists.holdsPlaced} />
          <Links title="Holds expiring" empty="No holds ending soon." rows={report.lists.holdsExpiring} />
          <Links title="Holds lapsed" empty="No lapsed holds." rows={report.lists.holdsLapsed} />
          <Links title="Open offers" empty="No open offers." rows={report.lists.offers} />
          <Links title="Confirmed shows" empty="No newly confirmed shows." rows={report.lists.confirmedShows} />
          <Links title="Follow-ups prepared" empty="No follow-up drafts this week." rows={report.lists.followUpsPrepared} />
          <Links title="Approvals waiting" empty="No approvals waiting." rows={report.lists.approvalsWaiting} />
          <Links title="Upcoming shows with missing details" empty="No upcoming shows need more details." rows={report.lists.upcomingAdvance} />
          <Links title="Deals accepted" empty="No deals accepted this week." rows={report.lists.dealsAccepted} />
          <Links title="Settlements finalized" empty="No settlements finalized this week." rows={report.lists.settlementsFinalized} />
          <Links title="Unpaid member shares" empty="No unpaid member shares." rows={report.lists.unpaidMemberShares} />
        </div>
      </SurfaceCard>

      {combined ? (
        <SurfaceCard elevated>
          <section className="space-y-3" data-testid="weekly-report-combined">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Combined · {combined.bandNames.join(" and ")}</h2>
            <p className="text-sm leading-relaxed text-[var(--text-primary)]">{combined.summary}</p>
            <dl>
              <Count label="Pitches sent" value={combined.counts.pitchesSent} />
              <Count label="Approvals waiting" value={combined.counts.approvalsWaiting} />
              <Count label="Confirmed shows" value={combined.counts.confirmedShows} />
              <Count label="Unpaid member shares" value={combined.counts.unpaidMemberShares} />
            </dl>
            {combined.needsYou.length ? (
              <ol className="space-y-1 text-sm">
                {combined.needsYou.map((item) => (
                  <li key={`${item.artistName}-${item.key}`} className="break-words">
                    <Link href={item.href} className="underline">{item.title}</Link>
                    <span className="text-[var(--text-secondary)]"> - {item.detail}</span>
                  </li>
                ))}
              </ol>
            ) : null}
          </section>
        </SurfaceCard>
      ) : null}
    </div>
  );
}
