import { PageHeader, SurfaceCard } from "@storyboard/ui";
import { ApiHttpError, serverApiFetch } from "@/lib/api-server";

type FailedJob = {
  band: string;
  job: string;
  attempts: number;
  failedAt: string | null;
};

export default async function AdminJobsPage() {
  let failures: FailedJob[];
  try {
    failures = await serverApiFetch<FailedJob[]>("/admin/jobs", { cache: "no-store" });
  } catch (error) {
    const denied = error instanceof ApiHttpError && [401, 403].includes(error.status);
    return <p role="alert">{denied ? "Platform admin access required." : "Could not load failed jobs. Reload to try again."}</p>;
  }

  return (
    <div className="space-y-5">
      <PageHeader title="Failed jobs" description="The 100 most recent failures across bands. Times are in UTC." />
      <SurfaceCard>
        {failures.length === 0 ? <p>No failed jobs are recorded.</p> : (
          <ul className="divide-y divide-[var(--border)]">
            {failures.map((failure, index) => (
              <li key={index} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <div className="min-w-0 wrap-anywhere">
                  <p className="font-semibold">{failure.band}</p>
                  <p className="text-[var(--text-secondary)]">{failure.job}</p>
                </div>
                <div className="tabular-nums">
                  <p>{failure.attempts} {failure.attempts === 1 ? "attempt" : "attempts"}</p>
                  {failure.failedAt && <time dateTime={failure.failedAt} className="text-[var(--text-muted)]">{failure.failedAt.slice(0, 16).replace("T", " ")}</time>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </SurfaceCard>
    </div>
  );
}
