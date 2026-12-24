"use client";

import { Badge } from "@storyboard/ui";
import { useEffect, useState, type FormEvent } from "react";
import {
  operatorActionErrorMessage,
  VENUE_RELATIONSHIP_TIER_LABELS,
  VENUE_RELATIONSHIP_TIERS,
  VENUE_TOUCH_KIND_LABELS,
  type VenueRebookAnswer,
  type VenueRelationshipTier
} from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";

export type VenueRelationshipDetail = {
  venue: { id: string; name: string; relationshipTier: VenueRelationshipTier | null; primaryContactId: string | null };
  contacts: { id: string; fullName: string; role: string | null }[];
  lastContactedOn: string | null;
  summary: { showsPlayed: number; paidAsAgreed: number; notPaidAsAgreed: number; latestRebook: VenueRebookAnswer | null };
  showsNeedingOutcome: { id: string; title: string; on: string }[];
  timeline: { on: string; kind: string; text: string; eventId?: string }[];
};

const SUMMARY_MAX = 500;
const NOTE_KINDS = ["note", "call", "in_person"] as const;
const TIMELINE_LABELS: Record<string, string> = {
  ...VENUE_TOUCH_KIND_LABELS, pitch_sent: "Email sent", reply: "Reply", show: "Show", upcoming_show: "Upcoming show"
};
const REBOOK_LABELS: Record<VenueRebookAnswer, string> = { yes: "Would play again", maybe: "Maybe again", no: "Would not play again" };

/**
 * This band's history with one venue: how warm it is, who our person there
 * is, when we last talked, and how shows there went. Record only; nothing
 * here contacts the venue.
 */
export function VenueRelationshipCard({ venueId, artistId, canManage, today }: {
  venueId: string; artistId: string | null; canManage: boolean; today: string;
}) {
  const [detail, setDetail] = useState<VenueRelationshipDetail | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [kind, setKind] = useState<(typeof NOTE_KINDS)[number]>("note");
  const [occurredOn, setOccurredOn] = useState(today);
  const [summary, setSummary] = useState("");
  const [outcomeFor, setOutcomeFor] = useState<string | null>(null);
  const [outcomeText, setOutcomeText] = useState("");
  const [paid, setPaid] = useState<"" | "yes" | "no">("");
  const [rebook, setRebook] = useState<"" | VenueRebookAnswer>("");

  const path = `/venue-relationships/${encodeURIComponent(venueId)}`;

  useEffect(() => {
    if (!artistId) return;
    let live = true;
    scopedApiFetch(artistId)<VenueRelationshipDetail>(path)
      .then((loaded) => { if (live) { setDetail(loaded); setLoadError(""); } })
      .catch((cause: unknown) => {
        if (live) setLoadError(operatorActionErrorMessage(cause, "Could not load venue history. Close and reopen this venue to try again."));
      });
    return () => { live = false; };
  }, [artistId, path]);

  async function send(request: () => Promise<VenueRelationshipDetail>, done: string) {
    if (busy) return false;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      setDetail(await request());
      setFeedback(done);
      return true;
    } catch (cause) {
      setError(operatorActionErrorMessage(cause,
        "Could not check whether the change was saved. Reopen the venue and check its history before trying again.", [
          ["Choose one of this venue's contacts.", "Reopen the venue and choose a contact from its current list."],
          ["That date has not happened yet.", "That date has not happened yet. Choose today or an earlier date."],
          ["Choose a show this band played at this venue.", "Choose a show your band played at this venue."],
          ["Record how the show went after it happens.", "Come back after the show to record how it went."],
          ["How this show went is already recorded.", "Reopen the venue and read the show note in History."]
        ]));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function saveRelationship(patch: { tier?: VenueRelationshipTier | null; primaryContactId?: string | null }) {
    if (!artistId) return;
    void send(() => scopedApiFetch(artistId)<VenueRelationshipDetail>(path, { method: "PATCH", json: patch }), "Saved. Nothing was sent.");
  }

  async function addNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!artistId) return;
    const text = summary.trim();
    if (!text) { setError("Write what happened."); return; }
    if (occurredOn > today) { setError("That date has not happened yet. Choose today or an earlier date."); return; }
    const ok = await send(() => scopedApiFetch(artistId)<VenueRelationshipDetail>(`${path}/touches`, {
      method: "POST", json: { kind, occurredOn, summary: text }
    }), "Added to this venue's history. Nothing was sent.");
    if (ok) setSummary("");
  }

  async function addOutcome(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!artistId || !outcomeFor || !detail) return;
    const show = detail.showsNeedingOutcome.find((item) => item.id === outcomeFor);
    const text = outcomeText.trim();
    if (!show) return;
    if (!text) { setError("Write how the show went."); return; }
    if (!rebook) { setError("Say whether you would play there again."); return; }
    const occurred = show.on > today ? today : show.on;
    const ok = await send(() => scopedApiFetch(artistId)<VenueRelationshipDetail>(`${path}/touches`, {
      method: "POST",
      json: { kind: "show_outcome", occurredOn: occurred, summary: text, eventId: show.id, paidAsAgreed: paid === "" ? null : paid === "yes", wouldRebook: rebook }
    }), `Recorded how ${show.title} went.`);
    if (ok) { setOutcomeFor(null); setOutcomeText(""); setPaid(""); setRebook(""); }
  }

  if (!artistId) return null;
  if (loadError && !detail) return <p role="alert" className="text-xs text-amber-200">{loadError}</p>;
  if (!detail) return <p role="status" className="text-xs text-[var(--text-muted)]">Loading history…</p>;

  const { summary: facts } = detail;
  return (
    <section aria-label="Relationship" className="space-y-3 border-t border-[var(--border)] pt-3 text-sm" data-testid="venue-relationship">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Relationship</h3>
        {detail.venue.relationshipTier ? <Badge variant="violet">{VENUE_RELATIONSHIP_TIER_LABELS[detail.venue.relationshipTier]}</Badge> : null}
      </div>
      <p className="text-xs text-[var(--text-secondary)]">
        Last contacted: {detail.lastContactedOn ?? "never"} · Shows played: {facts.showsPlayed}
        {facts.paidAsAgreed + facts.notPaidAsAgreed > 0 ? ` · Paid as agreed ${facts.paidAsAgreed} of ${facts.paidAsAgreed + facts.notPaidAsAgreed}` : ""}
        {facts.latestRebook ? ` · ${REBOOK_LABELS[facts.latestRebook]}` : ""}
      </p>
      {facts.notPaidAsAgreed > 0 ? (
        <p className="text-xs text-[var(--text-secondary)]">Check the settlement before asking for another date. Nothing is sent.</p>
      ) : null}
      {facts.latestRebook === "yes" || facts.latestRebook === "maybe" ? (
        <p className="text-xs text-[var(--text-secondary)]">Prepare a private pitch if you want to ask for another date. Nothing is sent.</p>
      ) : null}
      {facts.latestRebook === "no" ? (
        <p className="text-xs text-[var(--text-secondary)]">Do not prepare another pitch unless you decide to. Nothing is sent.</p>
      ) : null}

      {canManage ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="sb-label">How warm</span>
            <select className="sb-input mt-1.5" name="relationshipTier" disabled={busy} value={detail.venue.relationshipTier ?? ""}
              onChange={(event) => saveRelationship({ tier: (event.target.value || null) as VenueRelationshipTier | null })}>
              <option value="">Not set</option>
              {VENUE_RELATIONSHIP_TIERS.map((tier) => <option key={tier} value={tier}>{VENUE_RELATIONSHIP_TIER_LABELS[tier]}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="sb-label">Our person there</span>
            <select className="sb-input mt-1.5" name="primaryContactId" disabled={busy || !detail.contacts.length} value={detail.venue.primaryContactId ?? ""}
              onChange={(event) => saveRelationship({ primaryContactId: event.target.value || null })}>
              <option value="">{detail.contacts.length ? "Not set" : "No contacts at this venue"}</option>
              {detail.contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.role ? `${contact.fullName} (${contact.role})` : contact.fullName}</option>)}
            </select>
          </label>
        </div>
      ) : detail.venue.primaryContactId ? (
        <p className="text-xs">Our person: {detail.contacts.find((contact) => contact.id === detail.venue.primaryContactId)?.fullName ?? "Not set"}</p>
      ) : null}

      {canManage && detail.showsNeedingOutcome.length ? (
        <div className="space-y-2">
          <p className="text-xs text-[var(--text-muted)]">How did these shows go?</p>
          {detail.showsNeedingOutcome.map((show) => outcomeFor === show.id ? (
            <form key={show.id} className="space-y-2 rounded border border-[var(--border)] p-2" onSubmit={addOutcome}>
              <p className="text-xs font-semibold">{show.title} · {show.on}</p>
              <label className="block">
                <span className="sb-label">How it went</span>
                <textarea className="sb-input mt-1.5" name="outcomeSummary" maxLength={SUMMARY_MAX} required value={outcomeText}
                  onChange={(event) => setOutcomeText(event.target.value)} />
              </label>
              <label className="block">
                <span className="sb-label">Paid as agreed?</span>
                <select className="sb-input mt-1.5" name="paidAsAgreed" value={paid} onChange={(event) => setPaid(event.target.value as "" | "yes" | "no")}>
                  <option value="">Not sure</option><option value="yes">Yes</option><option value="no">No</option>
                </select>
              </label>
              <label className="block">
                <span className="sb-label">Play there again?</span>
                <select className="sb-input mt-1.5" name="wouldRebook" required value={rebook} onChange={(event) => setRebook(event.target.value as "" | VenueRebookAnswer)}>
                  <option value="">Choose</option><option value="yes">Yes</option><option value="maybe">Maybe</option><option value="no">No</option>
                </select>
              </label>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className="sb-btn-primary min-h-11" disabled={busy}>{busy ? "Saving…" : "Save outcome"}</button>
                <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => { setOutcomeFor(null); setError(""); }}>Cancel</button>
              </div>
            </form>
          ) : (
            <button key={show.id} type="button" className="sb-btn-secondary min-h-11" onClick={() => { setOutcomeFor(show.id); setFeedback(""); }}>
              {`Record how ${show.title} went`}
            </button>
          ))}
        </div>
      ) : null}

      {canManage ? (
        <form className="space-y-2" onSubmit={addNote}>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="sb-label">What</span>
              <select className="sb-input mt-1.5" name="touchKind" value={kind} onChange={(event) => setKind(event.target.value as (typeof NOTE_KINDS)[number])}>
                {NOTE_KINDS.map((item) => <option key={item} value={item}>{VENUE_TOUCH_KIND_LABELS[item]}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="sb-label">When</span>
              <input className="sb-input mt-1.5" type="date" name="occurredOn" max={today} required value={occurredOn}
                onChange={(event) => setOccurredOn(event.target.value)} />
            </label>
          </div>
          <label className="block">
            <span className="sb-label">What happened</span>
            <textarea className="sb-input mt-1.5" name="touchSummary" maxLength={SUMMARY_MAX} required value={summary}
              onChange={(event) => setSummary(event.target.value)} />
          </label>
          <button type="submit" className="sb-btn-secondary min-h-11" disabled={busy}>{busy ? "Saving…" : "Add to history"}</button>
        </form>
      ) : null}

      {feedback ? <p role="status" className="text-xs">{feedback}</p> : null}
      {error ? <p role="alert" className="text-xs text-amber-200">{error}</p> : null}

      {detail.timeline.length ? (
        <ol className="space-y-1 text-xs" aria-label="History">
          {detail.timeline.map((item, index) => (
            <li key={`${item.on}-${item.kind}-${index}`}>
              <span className="text-[var(--text-muted)]">{item.on} · {TIMELINE_LABELS[item.kind] ?? "Activity"}:</span> {item.text}
            </li>
          ))}
        </ol>
      ) : <p className="text-xs text-[var(--text-muted)]">No history with this venue yet.</p>}
    </section>
  );
}
