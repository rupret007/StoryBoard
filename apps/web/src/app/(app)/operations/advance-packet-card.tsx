"use client";

import { useEffect, useState } from "react";
import { ADVANCE_REPLY_LABELS, formatRecordedShowTime, type AdvancePacket, type AdvanceReplyValues, type PaymentReminderSpec } from "@storyboard/shared";
import { publicApiBaseUrl, scopedApiFetch } from "@/lib/api";

type Show = { id: string; title: string; type: string };

export type AdvancePacketView = {
  event: { id: string; title: string; cancelled: boolean; confirmed: boolean; timezone: string | null };
  emailProblem: string | null;
  fieldNotes: { parkingNotes: string | null; hospitalityNotes: string | null; guestListNotes: string | null };
  packet: { status: "draft" | "approved"; approvedAt: string | null; updatedAt: string; content: AdvancePacket; stale: boolean } | null;
  preview: AdvancePacket;
  reminders: { specs: PaymentReminderSpec[]; skipped: string[] };
};

type ReplyPreview = { updates: AdvanceReplyValues; manual: string[]; review: string };
type EmailDraft = { id: string; status: string };
type ReminderResult = { tasks: { kind: string; title: string; created: boolean; updated: boolean; status: string }[]; skipped: string[] };

function messageOf(cause: unknown, fallback: string) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;
}

/**
 * The show's advance packet, built from the deal and the show. A member
 * drafts it, an owner approves the exact draft, and a person shares it.
 * Payment check-ins are tasks. Nothing here sends, signs or moves money.
 */
export function AdvancePacketCard({ artistId, canManage, isOwner, shows, initialEventId = null }: { artistId: string | null; canManage: boolean; isOwner: boolean; shows: Show[]; initialEventId?: string | null }) {
  const [eventId, setEventId] = useState(initialEventId ?? "");
  const [view, setView] = useState<AdvancePacketView | null>(null);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState("");
  const [replyPreview, setReplyPreview] = useState<ReplyPreview | null>(null);
  const [emailApproval, setEmailApproval] = useState<EmailDraft | null>(null);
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
    setReply("");
    setReplyPreview(null);
    setEmailApproval(null);
    setMessage("");
    setError("");
    if (!id || !artistId) return;
    void run(() => scopedApiFetch(artistId)<AdvancePacketView>(`/advance-packets/${encodeURIComponent(id)}`), setView, "The packet could not be loaded. Try again.");
  }

  useEffect(() => {
    if (initialEventId) load(initialEventId);
  }, [artistId, initialEventId]);

  const eventPath = `/events/${encodeURIComponent(eventId)}`;
  const path = `/advance-packets/${encodeURIComponent(eventId)}`;
  const prepareEmail = () => artistId && void run(
    () => scopedApiFetch(artistId)<EmailDraft>(`${path}/prepare-email`, { method: "POST" }),
    setEmailApproval, "The advance email could not be prepared.");
  const previewReply = () => artistId && void run(
    () => scopedApiFetch(artistId)<ReplyPreview>(`${path}/reply-preview`, { method: "POST", json: { body: reply } }),
    setReplyPreview, "The venue reply could not be read.");
  const applyReply = () => artistId && replyPreview && void run(async () => {
    const api = scopedApiFetch(artistId);
    const { applied } = await api<{ applied: number }>(`${path}/reply-apply`, { method: "POST", json: {
      body: reply, review: replyPreview.review
    } });
    const next = await api<AdvancePacketView>(path);
    return { applied, next };
  }, ({ applied, next }) => {
    setView(next);
    setReplyPreview({ ...replyPreview, updates: {} });
    setEmailApproval(null);
    setMessage(`Saved ${applied} advance details.`);
  }, "The reviewed details could not be saved.");
  const print = () => artistId && void run(async () => {
    const response = await fetch(`${publicApiBaseUrl()}${path}/pdf`, {
      credentials: "include", cache: "no-store", headers: { "x-artist-id": artistId }
    });
    if (!response.ok) throw new Error("The advance sheet could not be downloaded.");
    return response.blob();
  }, (blob) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "advance-sheet.pdf";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "The PDF could not be downloaded.");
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
    <section id="advance-packet" className="sb-card mt-6 space-y-4 p-4" aria-label="Advance packet">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Advance packet</h2>
        <p className="text-sm text-slate-300">Built from the deal and the show. It stays a draft until an owner approves it, and nothing is sent: you share it yourself.</p>
      </div>
      <label className="block text-sm">
        Show
        <select className="sb-input mt-1 block w-full" value={eventId} disabled={busy} onChange={(event) => load(event.target.value)}>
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
          {shown ? <pre className="whitespace-pre-wrap break-words rounded-lg border border-white/10 p-3 text-xs">{shown.text}</pre> : null}
          <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={print}>Download printable sheet</button>
          {view.event.confirmed && canManage ? (
            <section className="space-y-3" aria-label="Venue advance">
              <h3 className="font-medium">Venue advance</h3>
              {view.emailProblem ? <p className="text-xs text-slate-300">{view.emailProblem}</p> :
                <button className="sb-btn-secondary min-h-11" type="button" disabled={busy} onClick={prepareEmail}>Draft advance email</button>}
              {emailApproval ? <p role="status"><a className="underline" href={`/approvals#approval-${emailApproval.id}`}>Open advance email approval</a> · {emailApproval.status}</p> : null}
              <label className="block text-sm">Paste the venue reply
                <textarea className="sb-input mt-1 block w-full" maxLength={20_000} rows={5} value={reply} disabled={busy}
                  onChange={(event) => { setReply(event.target.value); setReplyPreview(null); }} />
              </label>
              <button className="sb-btn-secondary min-h-11" type="button" disabled={busy || !reply.trim()} onClick={previewReply}>Review reply details</button>
              {replyPreview ? <div className="space-y-2">
                <dl className="space-y-1 text-sm">
                  {Object.entries(replyPreview.updates).map(([key, value]) => <div key={key} className="flex flex-wrap gap-x-2">
                    <dt className="capitalize">{ADVANCE_REPLY_LABELS[key]}</dt><dd>{key.endsWith("At")
                      ? formatRecordedShowTime(value, view.event.timezone) : key === "setLength" ? `${value} minutes` : value}</dd>
                  </div>)}
                </dl>
                {Object.keys(replyPreview.updates).length
                  ? <button className="sb-btn-primary min-h-11" type="button" disabled={busy} onClick={applyReply}>Save reviewed details</button>
                  : null}
                {replyPreview.manual.length ? <>
                  <p className="text-sm">Review these lines manually. Ask the owner to handle money and contract terms.</p>
                  <ul className="list-inside list-disc break-words text-sm">{replyPreview.manual.map((line, index) => <li key={index}>{line}</li>)}</ul>
                </> : null}
              </div> : null}
              <details className="space-y-2">
                <summary className="cursor-pointer text-sm">Enter logistics manually</summary>
                <a className="text-sm underline" href={`/operations?tab=events&event=${encodeURIComponent(eventId)}&focus=details`}>Edit show times, address, and production</a>
                <form key={JSON.stringify(view.fieldNotes)} className="space-y-2" onSubmit={(event) => {
                  event.preventDefault();
                  if (!artistId) return;
                  const form = new FormData(event.currentTarget);
                  const fields = ["parkingNotes", "hospitalityNotes", "guestListNotes"] as const;
                  const entries = fields.map((field) => [field, String(form.get(field) ?? "").trim() || null] as const);
                  const notes = Object.fromEntries(entries.filter(([field, value]) => value !== (view.fieldNotes[field] ?? null)));
                  void run(async () => {
                    const api = scopedApiFetch(artistId);
                    if (Object.keys(notes).length) await api(eventPath, { method: "PATCH", json: notes });
                    return api<AdvancePacketView>(path);
                  }, (next) => { setView(next); setReplyPreview(null); setEmailApproval(null); setMessage("Show notes saved."); },
                  "The show notes could not be saved.");
                }}>
                  {([["Parking", "parkingNotes"], ["Hospitality", "hospitalityNotes"], ["Guest list", "guestListNotes"]] as const).map(([label, field]) => <label className="block text-sm" key={field}>{label}
                    <textarea name={field} className="sb-input mt-1 block w-full" defaultValue={view.fieldNotes?.[field] ?? ""} maxLength={field === "hospitalityNotes" ? 3000 : 2000} />
                  </label>)}
                  <button className="sb-btn-secondary min-h-11" disabled={busy}>Save show notes</button>
                </form>
              </details>
            </section>
          ) : null}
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
