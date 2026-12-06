"use client";

import { operatorActionErrorMessage } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { MailCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

export type FollowUpRow = {
  recipientId: string;
  campaignId: string;
  campaignName: string;
  prospectName: string;
  followUpCount: number;
  followUpDueAt: string | null;
  due: boolean;
  step: number | null;
  reason: string | null;
};

const stepLabel = (step: number | null) => (step === 1 ? "Day-7 follow-up" : "Last follow-up (day 14)");

export function FollowUpsPanel({ artistId, canManage, rows }: { artistId: string | null; canManage: boolean; rows: FollowUpRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const due = rows.filter((row) => row.due);
  const waiting = rows.filter((row) => row.reason === "approval_pending").length;
  const done = rows.filter((row) => row.reason === "sequence_complete").length;

  async function prepare() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await scopedApiFetch(canManage ? artistId : null)<{ prepared: number; approvals: unknown[] }>(
        "/booking-campaigns/follow-ups/prepare", { method: "POST", json: {} });
      setMessage(`${result.prepared} follow-up(s) are waiting in Approvals. Nothing was sent.`);
      router.refresh();
    } catch (cause) {
      setError(operatorActionErrorMessage(cause,
        "Could not check whether follow-ups were prepared. Look in Approvals before trying again.", [
          ["Choose recipients whose follow-up is due", "Refresh the page to see which follow-ups are still due."]
        ]));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard>
      <section aria-labelledby="follow-ups-heading">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="follow-ups-heading" className="text-lg font-semibold">Follow-ups</h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              One follow-up 7 days after a pitch, one last note 14 days later, then StoryBoard stops. A reply, a decline, an opt-out or a do-not-contact venue stops it sooner. Each batch waits in Approvals for you.
            </p>
          </div>
          {canManage && due.length ? (
            <button type="button" className="sb-btn-primary inline-flex items-center gap-2" disabled={busy} onClick={() => void prepare()}>
              <MailCheck className="h-4 w-4" aria-hidden="true" />
              {busy ? "Preparing…" : `Prepare ${due.length} follow-up${due.length === 1 ? "" : "s"} for approval`}
            </button>
          ) : null}
        </div>
        <p className="mt-3 text-sm">
          <Badge variant={due.length ? "warning" : "neutral"}>{due.length} due</Badge>{" "}
          <Badge variant="neutral">{waiting} waiting in Approvals</Badge>{" "}
          <Badge variant="neutral">{done} finished</Badge>
        </p>
        {due.length ? (
          <ul className="mt-3 space-y-1 text-sm">
            {due.slice(0, 10).map((row) => (
              <li key={row.recipientId}>{row.prospectName} — {stepLabel(row.step)} · {row.campaignName}</li>
            ))}
            {due.length > 10 ? <li>and {due.length - 10} more</li> : null}
          </ul>
        ) : <p className="mt-3 text-sm text-[var(--text-secondary)]">No follow-ups are due today.</p>}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message} <Link href="/approvals" className="underline">Open Approvals</Link></p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
