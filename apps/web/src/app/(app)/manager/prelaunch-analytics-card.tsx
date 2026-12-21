"use client";

import type { PrelaunchAnalyticsReport, PrelaunchReadinessItem, PrelaunchReadinessStatus } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

const GROUPS: [PrelaunchReadinessStatus, string, string][] = [
  ["launch_blocking", "Launch blocking", "prelaunch-blocking"],
  ["pending_verification", "Pending verification", "prelaunch-pending"],
  ["completed", "Completed", "prelaunch-completed"]
];

function statusGroups(items: PrelaunchReadinessItem[]) {
  return GROUPS.flatMap(([status, label, id]) => {
    const rows = items.filter((item) => item.status === status);
    return rows.length === 0 ? [] : [{ status, label, id, rows }];
  });
}

function statusList(items: PrelaunchReadinessItem[], testId: string) {
  return (
    <div className="mt-2 space-y-4" data-testid={testId}>
      {statusGroups(items).map((group) => (
        <div key={group.status}>
          <h4 className="text-sm font-semibold text-[var(--text-primary)]">{group.label}</h4>
          <ul className="mt-2 space-y-3">
            {group.rows.map((item) => (
              <li key={item.id} className="min-w-0" data-testid={`${group.id}-${item.id}`}>
                <p className="text-sm font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.title}</p>
                <p className={`mt-1 text-sm [overflow-wrap:anywhere] ${item.status === "launch_blocking" ? "text-[var(--danger)]" : "text-[var(--text-secondary)]"}`}>
                  {item.statusLabel}{item.owner ? `. ${item.owner}` : ""}
                </p>
                <p className="mt-1 text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.detail}</p>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function PrelaunchAnalyticsCard({ artistId }: { artistId: string }) {
  const [report, setReport] = useState<PrelaunchAnalyticsReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setReport(null);
    setError(null);
    scopedApiFetch(artistId)<PrelaunchAnalyticsReport>("/manager/prelaunch-analytics", { signal: controller.signal })
      .then((value) => { if (active) setReport(value); })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : "Pre-launch analytics did not load. Reload to try again.");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [artistId]);

  return <PrelaunchAnalyticsView report={report} error={error} />;
}

export function PrelaunchAnalyticsView({ report, error }: { report: PrelaunchAnalyticsReport | null; error: string | null }) {
  return (
    <section className="min-w-0" aria-labelledby="prelaunch-analytics-heading" data-testid="prelaunch-analytics" data-voice={report?.voiceKey ?? "unknown"}>
      <SurfaceCard className="space-y-4">
        <div className="min-w-0">
          <h2 id="prelaunch-analytics-heading" className="text-lg font-semibold">Pre-launch analytics</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
            GoatCounter, UTM attribution, historical baselines, and launch readiness for this band. Nothing is fetched or sent.
          </p>
        </div>
        {error ? <p className="text-sm text-[var(--danger)]" role="alert">{error}</p> : null}
        {!report && !error ? <p className="text-sm text-[var(--text-secondary)]">Checking pre-launch analytics.</p> : null}
        {report?.voiceKey === "unknown" ? (
          <p className="text-sm text-[var(--text-primary)]">No launch profile is configured for this band.</p>
        ) : report ? (
          <div className="space-y-5">
            <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]" data-testid="prelaunch-priority">{report.priorityNote}</p>
            <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{report.notice}</p>
            {report.goatcounter ? (
              <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]" data-testid="prelaunch-site-code">
                {`${report.bandLabel} GoatCounter site code ${report.goatcounter.siteCode}. ${report.goatcounter.canonicalUrl}`}
              </p>
            ) : (
              <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">This band has no pre-launch GoatCounter site code.</p>
            )}
            <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">
              {`UTM parameters: ${report.utmParameters.join(", ")}.`}
            </p>
            {report.utmConvention ? (
              <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]" data-testid="prelaunch-utm">
                {`${report.utmConvention.label}: ${report.utmConvention.href}`}
              </p>
            ) : (
              <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">No canonical UTM campaign was in the Dec 17 handoff for this band.</p>
            )}
            {report.otherBands.length > 0 ? (
              <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]" data-testid="prelaunch-peers">
                {`Equal priority: ${report.otherBands.map((band) => `${band.label} (${band.siteCode})`).join(", ")}.`}
              </p>
            ) : null}
            <div data-testid="prelaunch-historical">
              <h3 className="text-base font-semibold">Historical baselines</h3>
              {report.historicalBaselines.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--text-primary)]">No Dec 17 follower baseline is on file. A later launch baseline will not replace one.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {report.historicalBaselines.map((row) => (
                    <li key={row.id} className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">
                      {row.countLabel && row.count != null
                        ? `${row.label}: ${row.count} ${row.countLabel.toLowerCase()}${row.accountRef ? ` (${row.accountRef})` : ""}. Preserved.`
                        : `${row.label}: ${row.website ?? "recorded"}. Preserved.`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div data-testid="prelaunch-launch">
              <h3 className="text-base font-semibold">Launch baselines</h3>
              {report.launchBaselines.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--text-primary)]">No launch baseline is recorded. Historical counts stay as they were on Dec 17.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {report.launchBaselines.map((row) => {
                    const count = row.followers != null ? `${row.followers} followers` : row.subscribers != null ? `${row.subscribers} subscribers` : row.landingArrivals != null ? `${row.landingArrivals} landing arrivals` : "recorded";
                    const label = row.platform === "facebook" ? "Facebook" : row.platform === "instagram" ? "Instagram" : row.platform === "youtube" ? "YouTube" : row.platform === "goatcounter" ? "GoatCounter" : row.platform;
                    return (
                      <li key={`${row.platform}-${row.capturedAt}`} className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">
                        {`${label} launch baseline: ${count}${row.siteCode ? ` (${row.siteCode})` : ""}`}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div>
              <h3 className="text-base font-semibold">Readiness</h3>
              {statusList(report.readiness, "prelaunch-readiness")}
            </div>
            <div>
              <h3 className="text-base font-semibold">Production validation checklist</h3>
              {statusList(report.checklist, "prelaunch-checklist")}
            </div>
          </div>
        ) : null}
      </SurfaceCard>
    </section>
  );
}
