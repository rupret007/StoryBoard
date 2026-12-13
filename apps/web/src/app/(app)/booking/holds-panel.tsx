"use client";

import { HOLD_CONFLICT_PREFIX } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { CalendarClock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { scopedApiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";
import { formatHoldsCopyText } from "@/lib/holds-copy";

export type HoldItem = {
  id: string; title: string; venueName: string | null; date: string | null; expiresOn: string | null;
  state: "active" | "expiring" | "expired" | "no_expiry"; nextStep: string; conflicts: { kind: string; label: string }[];
};
export type HoldList = { today: string; timeZone: string; holds: HoldItem[] };
type Candidate = { id: string; title: string; stage: string };

const STATE: Record<HoldItem["state"], { label: string; variant: "neutral" | "warning" | "danger" | "success" }> = {
  active: { label: "Held", variant: "success" },
  expiring: { label: "Ends soon", variant: "warning" },
  expired: { label: "Ran out", variant: "danger" },
  no_expiry: { label: "No last day", variant: "warning" }
};
const HOLDABLE = new Set(["target", "outreach", "conversation", "offer"]);

function errorText(cause: unknown, fallback: string) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;
}

/** Tentative holds with a last day. Nothing here sends or writes to a calendar. */
export function HoldsPanel({ artistId, canManage, holds, opportunities, loadError }: {
  artistId: string | null; canManage: boolean; holds: HoldList | null; opportunities: Candidate[]; loadError: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [opportunityId, setOpportunityId] = useState("");
  const [date, setDate] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<{ mode: "copied" | "manual"; text: string; artistId: string | null; token: object } | null>(null);
  const [copyBand, setCopyBand] = useState(artistId);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (copyBand !== artistId) {
    setCopyBand(artistId);
    setCopy(null);
    if (copyTimer.current != null) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }
  const shownCopy = copy && copy.artistId === artistId ? copy : null;

  useEffect(() => () => {
    if (copyTimer.current != null) clearTimeout(copyTimer.current);
  }, []);

  function clearCopyTimer() {
    if (copyTimer.current != null) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }

  async function copySummary() {
    clearCopyTimer();
    const requested = artistId;
    const text = formatHoldsCopyText(holds?.holds ?? [], new Date(), holds?.timeZone || "UTC");
    const token = {};
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
      setCopy({ mode: "copied", text, artistId: requested, token });
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        setCopy((current) => current?.token === token ? null : current);
      }, 2500);
    } catch {
      setCopy({ mode: "manual", text, artistId: requested, token });
    }
  }
  const candidates = opportunities.filter((row) => HOLDABLE.has(row.stage));

  async function place(acknowledgeConflicts: boolean) {
    if (!opportunityId || !date || !expiresOn) {
      setError("Pick a booking, the show date and the hold's last day.");
      return;
    }
    setBusy("place");
    setError(null);
    setMessage(null);
    try {
      await scopedApiFetch(artistId)(`/booking/opportunities/${encodeURIComponent(opportunityId)}/hold`, {
        method: "POST", json: { date, expiresOn, ...(acknowledgeConflicts ? { acknowledgeConflicts: true } : {}) }
      });
      captureBandEvent("hold_created", { status: "held" });
      setConflict(false);
      setMessage("Date held. Nothing was sent and no calendar was changed.");
      setOpportunityId("");
      setDate("");
      setExpiresOn("");
      router.refresh();
    } catch (cause) {
      const text = errorText(cause, "The hold could not be placed. Try again.");
      setConflict(text.startsWith(HOLD_CONFLICT_PREFIX));
      setError(text);
    } finally {
      setBusy(null);
    }
  }

  async function release(hold: HoldItem) {
    setBusy(hold.id);
    setError(null);
    setMessage(null);
    try {
      await scopedApiFetch(artistId)(`/booking/opportunities/${encodeURIComponent(hold.id)}/release-hold`, { method: "POST", json: {} });
      // Why and from what state only; never the booking, venue or dates.
      captureBandEvent("hold_released", { reason: hold.state === "expired" ? "expired" : "manual", status: hold.state });
      setMessage(`Released the hold on ${hold.title}. Nothing was sent.`);
      router.refresh();
    } catch (cause) {
      setError(errorText(cause, "The hold could not be released. Try again."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <SurfaceCard>
      <section id="holds" aria-labelledby="holds-heading" data-testid="holds">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h2 id="holds-heading" className="text-lg font-semibold">Holds</h2>
        </div>
        {holds && !loadError ? <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
          <button type="button" className="sb-btn-secondary min-h-11 max-w-full min-w-0 whitespace-normal" data-testid="copy-holds-summary" onClick={() => void copySummary()}>Copy holds summary</button>
          {shownCopy?.mode === "copied" ? <span role="status" data-testid="copy-holds-summary-status" className="inline-flex min-h-11 items-center rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-3 text-sm font-medium text-[var(--text-secondary)]">Copied</span> : null}
        </div> : null}
        {shownCopy?.mode === "manual" ? <div className="mt-3 min-w-0 max-w-full" data-testid="copy-holds-fallback-wrap">
          <p role="status" className="text-xs text-[var(--text-muted)]">Select and copy the holds summary. Nothing was sent.</p>
          <textarea aria-label="Holds summary" data-testid="copy-holds-fallback" className="sb-input box-border mt-1.5 min-h-11 w-full min-w-0 max-w-full" readOnly value={shownCopy.text} rows={6} />
          <button type="button" className="sb-btn-secondary mt-2 min-h-11 max-w-full whitespace-normal" data-testid="copy-holds-dismiss" onClick={() => setCopy(null)}>Dismiss</button>
        </div> : null}
        {loadError || !holds ? (
          <p role="alert" className="mt-3 text-sm text-amber-100">Holds could not be loaded. Refresh to try again; a missing list does not mean no dates are held.</p>
        ) : holds.holds.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--text-secondary)]">No dates on hold.</p>
        ) : (
          <ol className="mt-4 space-y-3">
            {holds.holds.map((hold) => (
              <li key={hold.id} id={`hold-${hold.id}`} className="scroll-mt-6 rounded-lg border border-[var(--border-subtle)] p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={STATE[hold.state].variant}>{STATE[hold.state].label}</Badge>
                  <span className="font-semibold wrap-anywhere">{hold.title}</span>
                  {hold.venueName ? <span className="text-[var(--text-secondary)] wrap-anywhere">{hold.venueName}</span> : null}
                </div>
                <p className="mt-1">Show date: {hold.date ?? "not set"} · Last day: {hold.expiresOn ?? "not set"}</p>
                {hold.conflicts.length ? (
                  <p className="mt-1 text-amber-100">Also that day: {hold.conflicts.map((item) => item.label).join("; ")}</p>
                ) : null}
                <p className="mt-2 font-medium">{hold.state === "expired"
                  ? "Check that the venue still agrees to the date and terms before recording the show."
                  : "Record the show once the venue agrees to the date and terms."}</p>
                {canManage ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <a href={`/booking?opportunity=${encodeURIComponent(hold.id)}#opportunity-${encodeURIComponent(hold.id)}`}
                      className="sb-btn-primary min-h-11">Review and confirm show</a>
                    <button type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null} onClick={() => void release(hold)}>
                      {busy === hold.id ? "Releasing…" : "Release"}
                    </button>
                  </div>
                ) : <p className="mt-1 text-[var(--text-secondary)]">An owner or member can record the show.</p>}
              </li>
            ))}
          </ol>
        )}
        {canManage && holds ? (
          <form className="mt-4 grid gap-2 text-sm sm:grid-cols-3" onSubmit={(event) => { event.preventDefault(); void place(false); }}>
            <label className="grid gap-1">Booking
              <select className="sb-input" value={opportunityId} onChange={(event) => { setOpportunityId(event.target.value); setConflict(false); }}>
                <option value="">Pick a booking</option>
                {candidates.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}
              </select>
            </label>
            <label className="grid gap-1">Show date<input className="sb-input" type="date" value={date} onChange={(event) => { setDate(event.target.value); setConflict(false); }} /></label>
            <label className="grid gap-1">Hold until<input className="sb-input" type="date" value={expiresOn} max={date || undefined} onChange={(event) => setExpiresOn(event.target.value)} /></label>
            <div className="flex flex-wrap gap-2 sm:col-span-3">
              <button type="submit" className="sb-btn-primary min-h-11" disabled={busy !== null}>{busy === "place" ? "Holding…" : "Hold this date"}</button>
              {conflict ? (
                <button type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null} onClick={() => void place(true)}>Hold anyway</button>
              ) : null}
            </div>
          </form>
        ) : null}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message}</p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
