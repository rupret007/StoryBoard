import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { TEAM_ROLE_PRODUCT_NAMES, type BookingLoop } from "@storyboard/shared";
import { Badge, PageHeader, SurfaceCard } from "@storyboard/ui";
import { ArrowRight } from "lucide-react";
import Link from "next/link";

async function loadLoop() {
  const { artistId, canManage } = await serverBandAccess();
  const loop = await serverApiFetch<BookingLoop>("/booking-loop", {
    artistId, cache: "no-store"
  });
  return { loop, canManage };
}

export default async function BookingLoopPage() {
  const data = await loadLoop().catch(() => null);
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader
        title="Weekly loop"
        description="Work through replies, offers, holds, show logistics, and your next round of pitch drafts."
      />
      {!data ? (
        <SurfaceCard>
          <p role="alert">The weekly loop could not be loaded. Refresh to try again.</p>
        </SurfaceCard>
      ) : (
        <>
          {data.loop.firstRun ? (
            <SurfaceCard>
              <p>{data.loop.firstRun.message}</p>
              <Link className="sb-btn-primary mt-3 min-h-11" href={data.loop.firstRun.href}>
                Get started <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </SurfaceCard>
          ) : data.loop.nextStepId === null ? (
            <SurfaceCard><p>You’re caught up. Check back as new booking work comes in.</p></SurfaceCard>
          ) : null}
          <ol className="space-y-3">
            {data.loop.steps.map((step) => {
              const next = step.id === data.loop.nextStepId;
              const viewerDraft = step.id === "draft" && !data.canManage;
              return (
                <li key={step.id} aria-current={next ? "step" : undefined}>
                  <SurfaceCard className={`min-w-0 [overflow-wrap:anywhere] ${next ? "border-[var(--accent)]/50 bg-[var(--accent-muted)]" : ""}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold">{step.title}</h2>
                      <Badge variant="neutral">{step.count}</Badge>
                      {next ? <Badge variant="accent">Next step</Badge> : null}
                    </div>
                    {"items" in step ? step.items.length > 0 ? (
                      <ul className="mt-2 divide-y divide-[var(--border)] text-sm">
                        {step.items.map((item) => (
                          <li key={item.id}>
                            <Link href={item.href} className="flex min-h-11 flex-col justify-center py-2 hover:underline">
                              <span className="font-medium text-[var(--accent)]">{item.label}</span>
                              <span className="text-[var(--text-secondary)]">{item.detail}</span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="mt-2 text-sm text-[var(--text-secondary)]">Nothing needs attention.</p>
                      : <p className="mt-2 text-sm text-[var(--text-secondary)]">
                          {viewerDraft && step.count > 0
                            ? `An ${TEAM_ROLE_PRODUCT_NAMES.owner} or ${TEAM_ROLE_PRODUCT_NAMES.member} can draft this week’s pitches.`
                            : step.detail}
                        </p>}
                    {step.id === "targets" && data.loop.targets.length > 0 ? (
                      <ul className="mt-3 list-disc space-y-1 break-words pl-5 text-sm">
                        {data.loop.targets.map((target) => (
                          <li key={`${target.kind}:${target.id}`}>
                            {target.name} · {target.city}{target.fitScore !== null ? ` · Fit ${target.fitScore}` : ""}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Link href={viewerDraft ? "/booking?tab=campaigns" : step.href} className={`${next ? "sb-btn-primary" : "sb-btn-secondary"} min-h-11`}>
                        {step.id === "replies" ? "Open Booking inbox"
                          : step.id === "targets" ? "Find shows"
                          : step.id === "approvals" ? "Open Approvals"
                          : step.id === "offers" || step.id === "settle" ? "Open Deals"
                          : step.id === "advance" ? "Open show operations"
                          : step.href === "/booking" ? "Open Booking"
                          : step.id === "draft" && step.count > 0 && data.canManage ? "Start a draft campaign"
                          : "Open Pitch campaigns"}
                        <ArrowRight className="h-4 w-4" aria-hidden />
                      </Link>
                      {step.id === "targets" ? <Link href="/venues" className="sb-btn-secondary min-h-11">Open Venues</Link> : null}
                      {step.id === "follow-ups" && step.secondaryHref ? (
                        <Link href={step.secondaryHref} className="sb-btn-secondary min-h-11">Open Pitch campaigns</Link>
                      ) : null}
                    </div>
                  </SurfaceCard>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}
