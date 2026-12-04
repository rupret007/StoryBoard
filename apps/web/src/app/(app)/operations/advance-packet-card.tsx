"use client";

import { useState } from "react";
import type { AdvancePacket, PaymentReminderSpec } from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";

type Show = { id: string; title: string; type: string };

export type AdvancePacketView = {
  event: { id: string; title: string; cancelled: boolean };
  packet: { status: "draft" | "approved"; approvedAt: string | null; updatedAt: string; content: AdvancePacket; stale: boolean } | null;
  preview: AdvancePacket;
  reminders: { specs: PaymentReminderSpec[]; skipped: string[] };
};

type ReminderResult = { tasks: { kind: string; title: string; created: boolean; updated: boolean; status: string }[]; skipped: string[] };

function messageOf(cause: unknown, fallback: string) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;
}

/**
 * The show's advance packet, built from the deal and the show. A member
 * drafts it, an owner approves the exact draft, and a person shares it.
 * Payment check-ins are tasks. Nothing here sends, signs or moves money.
 */
export function AdvancePacketCard({ artistId, canManage, isOwner, shows }: { artistId: string | null; canManage: boolean; isOwner: boolean; shows: Show[] }) {
  const [eventId, setEventId] = useState("");
  const [view, setView] = useState<AdvancePacketView | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const gigs = shows.filter((show) => show.type === "gig");

  async function run<T>(request: () => Promise<T>, done: (result: T) => void, fallback: string) {
    if (!artistId || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      done(await request());
    } catch (cause) {
      setError(messageOf(cause, fallback));
    } finally {
      setBusy(false);
    }
  }

  function load(id: string) {
    setEventId(id);
    setView(null);
    setMessage("");
    setError("");
    if (!id || !artistId) return;
    void run(() => scopedApiFetch(artistId)<AdvancePacketView>(`/advance-packets/${encodeURIComponent(id)}`), setView, "The packet could not be loaded. Try again.");
  }

  const path = `/advance-packets/${encodeURIComponent(eventId)}`;
  const generate = () => artistId && void run(() => scopedApiFetch(artistId)<AdvancePacketView>(`${path}/generate`, { method: "POST" }),
    (next) => { setView(next); setMessage("Draft saved. Nothing was sent."); }, "The draft did not save. Try again.");
  const approve = () => artistId && view?.packet && void run(
    () => scopedApiFetch(artistId)<AdvancePacketView>(`${path}/approve`, { method: "POST", json: { expectedUpdatedAt: view.packet!.updatedAt } }),
    (next) => { setView(next); setMessage("Approved. Nothing was sent; share it yourself."); }, "The approval did not save. Try again.");
  const reminders = () => artistId && void run(() => scopedApiFetch(artistId)<ReminderResult>(`${path}/payment-reminders`, { method: "POST" }),
    (result) => {
      const changed = result.tasks.filter((task) => task.created || task.updated).length;
      setMessage(`${changed ? `${changed} payment check-in task${changed === 1 ? "" : "s"} added or updated.` : "Payment check-in tasks are already up to date."} Nothing was sent.${result.skipped.length ? ` ${result.skipped.join(" ")}` : ""}`);
    }, "The tasks did not save. Try again.");

  const shown = view?.packet && !view.packet.stale ? view.packet.content : view?.preview ?? null;
  const open = Boolean(view && !view.event.cancelled);

  return (
    <section className="sb-card mt-6 space-y-4 p-4" aria-label="Advance packet">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Advance packet</h2>
        <p className="text-sm text-slate-300">Built from the deal and the show. It stays a draft until an owner approves it, and nothing is sent: you share it yourself.</p>
      </div>
      <label className="block text-sm">
        Show
        <select className="sb-input mt-1 block w-full" value={eventId} onChange={(event) => load(event.target.value)}>
          <option value="">Pick a show</option>
          {gigs.map((show) => <option key={show.id} value={show.id}>{show.title}</option>)}
        </select>
      </label>
      {busy && !view ? <p className="text-sm text-slate-300">Loading…</p> : null}
      {view ? (
        <div className="space-y-3">
          <p className="text-sm">
            {view.event.cancelled ? "This show is cancelled."
              : !view.packet ? "No draft yet. This is a preview."
              : view.packet.stale ? "The show or deal changed since this draft. Regenerate it, then review it again."
              : view.packet.status === "approved" ? "Approved by an owner. Share it yourself." : "Draft, waiting for an owner to approve."}
          </p>
          {shown ? <pre className="whitespace-pre-wrap rounded-lg border border-white/10 p-3 text-xs">{shown.text}</pre> : null}
          {open && canManage ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={generate}>
                {view.packet ? "Regenerate draft" : "Save as draft"}
              </button>
              {isOwner && view.packet && !view.packet.stale && view.packet.status === "draft"
                ? <button type="button" className="sb-btn-primary min-h-11" disabled={busy} onClick={approve}>Approve this draft</button> : null}
              <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={reminders}>Add deposit and balance check-ins</button>
            </div>
          ) : null}
          {view.reminders.skipped.length ? <p className="text-xs text-slate-400">{view.reminders.skipped.join(" ")}</p> : null}
        </div>
      ) : null}
      {message ? <p className="text-sm text-emerald-200">{message}</p> : null}
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
    </section>
  );
}
