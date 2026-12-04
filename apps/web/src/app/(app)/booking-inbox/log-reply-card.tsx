"use client";

import { LOGGED_REPLY_CHANNELS, LOGGED_REPLY_CHANNEL_LABELS, LOGGED_REPLY_INTENTS, type LoggedReplyChannel, type LoggedReplyIntent } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

type Pitched = { id: string; venueName: string; city: string | null; campaignName: string; status: string };
type Reading = { intent: LoggedReplyIntent; proposedDate: string | null; proposedFeeMinor: number | null; questions: string[] };

const INTENT_LABELS: Record<LoggedReplyIntent, string> = {
  interested: "Interested", offer: "Offer", needs_info: "Question", decline: "Passed", out_of_office: "Out of office", unknown: "Unclear"
};

function reasonOf(cause: unknown, fallback: string) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;
}

/** Log a reply that came by phone, text, DM or someone's own email. It joins Needs you; nothing is sent. */
export function LogReplyCard({ artistId, canManage }: { artistId: string | null; canManage: boolean }) {
  const router = useRouter();
  const api = scopedApiFetch(artistId);
  const [pitched, setPitched] = useState<Pitched[] | null>(null);
  const [recipientId, setRecipientId] = useState("");
  const [channel, setChannel] = useState<LoggedReplyChannel>("phone");
  const [text, setText] = useState("");
  const [receivedOn, setReceivedOn] = useState("");
  const [reading, setReading] = useState<Reading | null>(null);
  const [intent, setIntent] = useState<LoggedReplyIntent>("unknown");
  const [date, setDate] = useState("");
  const [fee, setFee] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!canManage) return null;

  async function open() {
    setBusy(true);
    setError(null);
    try {
      const rows = await api<Pitched[]>("/logged-replies/recipients");
      setPitched(rows);
      setRecipientId(rows[0]?.id ?? "");
    } catch (cause) {
      setError(reasonOf(cause, "Pitched venues could not be loaded. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function read() {
    setBusy(true);
    setError(null);
    try {
      const result = await api<Reading>("/logged-replies/preview", { method: "POST", json: { text, ...(receivedOn ? { receivedOn } : {}) } });
      setReading(result);
      setIntent(result.intent);
      setDate(result.proposedDate ?? "");
      setFee(result.proposedFeeMinor === null ? "" : String(Math.round(result.proposedFeeMinor / 100)));
    } catch (cause) {
      setError(reasonOf(cause, "The reply could not be read. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const amount = fee.trim() ? Number(fee) : null;
    if (amount !== null && (!Number.isInteger(amount) || amount < 0)) { setError("Enter the fee in whole dollars."); return; }
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ venueName: string; pendingPitch: boolean }>("/logged-replies", { method: "POST", json: {
        recipientId, channel, text, ...(receivedOn ? { receivedOn } : {}), intent, proposedDate: date || null, proposedFee: amount
      } });
      setMessage(`The reply from ${result.venueName} is in Needs you. Nothing was sent.${result.pendingPitch ? " A pitch to them is still waiting in Approvals; decline it there if you don't want it to go out." : ""}`);
      setText(""); setReceivedOn(""); setReading(null);
      router.refresh();
    } catch (cause) {
      setError(reasonOf(cause, "The reply could not be saved. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard>
      <section aria-labelledby="log-reply-heading" id="log-reply" data-testid="log-reply">
        <h2 id="log-reply-heading" className="text-lg font-semibold">Log a reply</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">For answers that came by phone, text, DM or someone&apos;s own email. It joins Needs you so you can answer, hold a date or start a deal.</p>
        {pitched === null ? (
          <button type="button" className="sb-btn-secondary mt-3 min-h-11" disabled={busy} onClick={() => void open()}>Log a reply</button>
        ) : pitched.length === 0 ? (
          <p className="mt-3 text-sm">No pitched venues yet. Log a reply once a pitch is in Approvals or sent.</p>
        ) : (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-sm">Venue
              <select className="sb-input mt-1 w-full" value={recipientId} onChange={(event) => setRecipientId(event.target.value)}>
                {pitched.map((row) => <option key={row.id} value={row.id}>{row.venueName}{row.city ? `, ${row.city}` : ""} ({row.campaignName})</option>)}
              </select>
            </label>
            <label className="text-sm">How they answered
              <select className="sb-input mt-1 w-full" value={channel} onChange={(event) => setChannel(event.target.value as LoggedReplyChannel)}>
                {LOGGED_REPLY_CHANNELS.map((value) => <option key={value} value={value}>{LOGGED_REPLY_CHANNEL_LABELS[value]}</option>)}
              </select>
            </label>
            <label className="text-sm sm:col-span-2">What they said
              <textarea className="sb-input mt-1 min-h-24 w-full" maxLength={2000} value={text} onChange={(event) => { setText(event.target.value); setReading(null); }} />
            </label>
            <label className="text-sm">Day they answered (if not today)
              <input type="date" className="sb-input mt-1 w-full" value={receivedOn} onChange={(event) => { setReceivedOn(event.target.value); setReading(null); }} />
            </label>
            <div className="flex items-end">
              <button type="button" className="sb-btn-secondary min-h-11" disabled={busy || !text.trim() || !recipientId} onClick={() => void read()}>Read it</button>
            </div>
            {reading ? (
              <fieldset className="grid gap-3 sm:col-span-2 sm:grid-cols-3">
                <legend className="text-sm font-medium">Check what was read, then save</legend>
                <label className="text-sm">What they mean
                  <select className="sb-input mt-1 w-full" value={intent} onChange={(event) => setIntent(event.target.value as LoggedReplyIntent)}>
                    {LOGGED_REPLY_INTENTS.map((value) => <option key={value} value={value}>{INTENT_LABELS[value]}</option>)}
                  </select>
                </label>
                <label className="text-sm">Date they offered
                  <input type="date" className="sb-input mt-1 w-full" value={date} onChange={(event) => setDate(event.target.value)} />
                </label>
                <label className="text-sm">Fee ($)
                  <input inputMode="numeric" className="sb-input mt-1 w-full" value={fee} onChange={(event) => setFee(event.target.value)} />
                </label>
                {reading.questions.length ? <p className="text-sm sm:col-span-3">Their questions: {reading.questions.join(" ")}</p> : null}
                <div className="sm:col-span-3">
                  <button type="button" className="sb-btn-primary min-h-11" disabled={busy} onClick={() => void save()}>Save to the inbox</button>
                </div>
              </fieldset>
            ) : null}
          </div>
        )}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message}</p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
