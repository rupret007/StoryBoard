"use client";

import {
  bookingFollowUpCadencePatchSchema,
  describeTaskDueDate,
  followUpCadenceStepLabel,
  followUpCadenceSummary,
  operatorActionErrorMessage,
  parseBookingFollowUpCadence,
  type BookingFollowUpCadence
} from "@storyboard/shared";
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

export function FollowUpsPanel({ artistId, canManage, isOwner = false, rows, cadence }: {
  artistId: string | null;
  canManage: boolean;
  isOwner?: boolean;
  rows: FollowUpRow[];
  cadence?: BookingFollowUpCadence | null;
}) {
  const router = useRouter();
  const resolved = parseBookingFollowUpCadence(cadence ?? {});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [firstDays, setFirstDays] = useState(String(resolved.firstDays));
  const [secondDays, setSecondDays] = useState(String(resolved.secondDays));
  const [saved, setSaved] = useState(resolved);
  const [showApprovalsLink, setShowApprovalsLink] = useState(false);
  const due = rows.filter((row) => row.due);
  const waiting = rows.filter((row) => row.reason === "approval_pending").length;
  const done = rows.filter((row) => row.reason === "sequence_complete").length;
  const manual = rows.filter((row) => row.reason === "reply_tracking_unavailable" || row.reason === "manual_send_reported");
  const mismatch = rows.filter((row) => row.reason === "sender_mismatch");

  async function prepare() {
    setBusy(true);
    setError(null);
    setMessage(null);
    setShowApprovalsLink(false);
    try {
      const result = await scopedApiFetch(canManage ? artistId : null)<{ prepared: number; approvals: unknown[] }>(
        "/booking-campaigns/follow-ups/prepare", { method: "POST", json: {} });
      setMessage(`${result.prepared} follow-up(s) are waiting in Approvals. Nothing was sent.`);
      setShowApprovalsLink(true);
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

  async function saveCadence(event: { preventDefault(): void }) {
    event.preventDefault();
    const parsed = bookingFollowUpCadencePatchSchema.safeParse({
      firstDays: Number(firstDays),
      secondDays: Number(secondDays)
    });
    if (!parsed.success) {
      setError("Use whole days from 1 to 90 for both follow-ups.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    setShowApprovalsLink(false);
    try {
      const next = await scopedApiFetch(artistId)<BookingFollowUpCadence>(
        "/booking-campaigns/follow-ups/cadence", { method: "PATCH", json: parsed.data });
      setSaved(next);
      setFirstDays(String(next.firstDays));
      setSecondDays(String(next.secondDays));
      setMessage("Saved. Follow-ups already waiting keep their dates. Nothing was sent.");
      router.refresh();
    } catch (cause) {
      setError(operatorActionErrorMessage(cause,
        "Could not save follow-up cadence. Refresh the page and try again."));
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
              {followUpCadenceSummary(saved)} A reply, a decline, an opt-out or a do-not-contact venue stops it sooner. Each batch waits in Approvals for you.
            </p>
          </div>
          {canManage && due.length ? (
            <button type="button" className="sb-btn-primary inline-flex items-center gap-2" disabled={busy} onClick={() => void prepare()}>
              <MailCheck className="h-4 w-4" aria-hidden="true" />
              {busy ? "Preparing…" : `Prepare ${due.length} follow-up${due.length === 1 ? "" : "s"} for approval`}
            </button>
          ) : null}
        </div>
        {isOwner ? (
          <form data-testid="follow-up-cadence" className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={(event) => void saveCadence(event)}>
            <label className="block text-sm">
              <span className="sb-label">First follow-up (days after the pitch)</span>
              <input className="sb-input mt-1.5" type="number" min={1} max={90} step={1} value={firstDays}
                onChange={(event) => setFirstDays(event.target.value)} />
            </label>
            <label className="block text-sm">
              <span className="sb-label">Last follow-up (days after the first)</span>
              <input className="sb-input mt-1.5" type="number" min={1} max={90} step={1} value={secondDays}
                onChange={(event) => setSecondDays(event.target.value)} />
            </label>
            <button type="submit" className="sb-btn-secondary" disabled={busy}>Save cadence</button>
            <p className="sm:col-span-3 text-sm text-[var(--text-secondary)]">Still at most two follow-ups. Already stored due dates stay put. Nothing is sent.</p>
          </form>
        ) : null}
        <p className="mt-3 text-sm">
          <Badge variant={due.length ? "warning" : "neutral"}>{due.length} due</Badge>{" "}
          <Badge variant="neutral">{waiting} waiting in Approvals</Badge>{" "}
          <Badge variant="neutral">{done} finished</Badge>
        </p>
        {due.length ? (
          <ul className="mt-3 space-y-1 text-sm">
            {due.slice(0, 10).map((row) => (
              <li key={row.recipientId}>{row.prospectName} — {followUpCadenceStepLabel(row.step, saved)} · {row.campaignName}</li>
            ))}
            {due.length > 10 ? <li>and {due.length - 10} more</li> : null}
          </ul>
        ) : <p className="mt-3 text-sm text-[var(--text-secondary)]">No follow-ups are ready to prepare.</p>}
        {manual.length ? (
          <div className="mt-3 text-sm text-[var(--text-secondary)]">
            <p>{manual.length} pitch{manual.length === 1 ? " needs" : "es need"} manual follow-up. Check the original mailbox for replies before contacting anyone.</p>
            <ul className="mt-2 space-y-1">
              {manual.map((row) => {
                const dueDate = describeTaskDueDate(row.followUpDueAt);
                return (
                  <li key={row.recipientId}>
                    <a className="inline-flex min-h-11 items-center underline" href={`#campaign-recipient-${row.recipientId}`}>
                      {row.prospectName} · {row.campaignName}
                    </a>
                    {dueDate ? <span className="ml-2">Due {dueDate.label}</span> : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        {mismatch.length ? (
          <p className="mt-3 text-sm text-[var(--text-secondary)]">
            {mismatch.length} follow-up{mismatch.length === 1 ? " needs" : "s need"} the original band mailbox. Check or reconnect the band sender in Gmail settings.
          </p>
        ) : null}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message}{showApprovalsLink ? <> <Link href="/approvals" className="underline">Open Approvals</Link></> : null}</p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
