"use client";

import { quickApprovalView } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch } from "@/lib/api";
import type { ApprovalWorkQueue } from "@/lib/types";
import { ApprovalPitchFit } from "../approval-email-preview";

function errorText(cause: unknown) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message
    ? cause.message : "That did not work. Nothing changed. Try again.";
}

/**
 * Phone-first list of what is waiting on a decision. Approve and Not this one
 * record a decision only; nothing runs or sends from here.
 */
export function QuickQueue({ queue, loadError }: { queue: ApprovalWorkQueue | null; loadError: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, "approved" | "rejected">>({});
  const [error, setError] = useState<string | null>(null);

  if (loadError || !queue) {
    return <p role="alert" className="text-sm text-amber-100">{loadError ?? "The queue could not be loaded. Refresh to try again."}</p>;
  }
  const canDecide = queue.capabilities.canDecide;
  const items = queue.pendingDecision.map((item) => ({ ...quickApprovalView(item), pitchFit: item.pitchFit }));

  async function decide(id: string, decision: "approve" | "reject") {
    setBusy(id);
    setError(null);
    try {
      await apiFetch(`/approvals/${encodeURIComponent(id)}/${decision}`, { method: "POST", ...(decision === "reject" ? { json: {} } : {}) });
      setDone((current) => ({ ...current, [id]: decision === "approve" ? "approved" : "rejected" }));
      router.refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="quick-heading" data-testid="quick-queue" className="mx-auto max-w-xl space-y-3">
      <h2 id="quick-heading" className="text-lg font-semibold">{items.length ? `${items.length} waiting on you` : "Nothing waiting on you"}</h2>
      <p className="text-sm text-[var(--text-secondary)]">Approving records your decision. Nothing is sent from this screen; approved work runs as its own step in Approvals.</p>
      {!canDecide ? <p className="text-sm text-[var(--text-secondary)]">Your role can read the queue but not decide.</p> : null}
      <ol className="space-y-3">
        {items.map((item) => {
          const decided = done[item.id];
          return (
            <li key={item.id}>
              <SurfaceCard>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge variant="neutral">{item.kind}</Badge>
                  {item.count > 1 ? <span className="text-[var(--text-secondary)]">{`${item.count} items`}</span> : null}
                </div>
                <p className="mt-2 font-semibold wrap-anywhere">{item.title}</p>
                {item.pitchFit ? <ApprovalPitchFit fit={item.pitchFit} /> : null}
                {item.subject ? <p className="mt-1 text-sm wrap-anywhere">{item.subject}</p> : null}
                {item.excerpt ? <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere">{item.excerpt}</p> : null}
                {item.voiceFlags.length ? <p className="mt-1 text-sm text-amber-100">Reads machine-written: {item.voiceFlags.join(" ")} Edit before approving.</p> : null}
                {decided ? (
                  <p role="status" className="mt-3 text-sm font-semibold">{decided === "approved" ? "Approved. Nothing was sent." : "Set aside. Nothing was sent."}</p>
                ) : (
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    {canDecide ? (
                      <>
                        <button type="button" className="sb-btn-primary min-h-12" disabled={busy !== null} onClick={() => void decide(item.id, "approve")}>
                          {busy === item.id ? "Saving…" : "Approve"}
                        </button>
                        <button type="button" className="sb-btn-secondary min-h-12" disabled={busy !== null} onClick={() => void decide(item.id, "reject")}>
                          Not this one
                        </button>
                      </>
                    ) : null}
                    <Link href={item.editHref} className="sb-btn-secondary col-span-2 min-h-12 text-center">{item.editLabel}</Link>
                  </div>
                )}
              </SurfaceCard>
            </li>
          );
        })}
      </ol>
      {error ? <p role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      <p className="text-sm"><Link href="/approvals" className="underline">Open the full Approval center</Link></p>
    </section>
  );
}
