"use client";

import { operatorActionErrorMessage } from "@storyboard/shared";
import { Badge } from "@storyboard/ui";
import { useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { Venue } from "@/lib/types";

const REASON_MAX = 300;

/**
 * Per-band do-not-contact flag for one venue. While it is set, pitches,
 * follow-ups, replies and counters to this venue are refused. A member may
 * mark it with a reason; only an owner may clear it.
 */
export function VenueDoNotContact({ venue, artistId, canManage, onSaved }: {
  venue: Venue; artistId: string | null; canManage: boolean; onSaved: () => void;
}) {
  const [flagged, setFlagged] = useState(Boolean(venue.doNotContact));
  const [reason, setReason] = useState(venue.doNotContactReason ?? "");
  const [since, setSince] = useState(venue.doNotContactAt ?? null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  async function save(doNotContact: boolean) {
    if (!artistId || busy) return;
    const trimmed = reason.trim();
    if (doNotContact && !trimmed) {
      setError("Say why this venue should not be contacted.");
      return;
    }
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const saved = await scopedApiFetch(artistId)<Venue>(`/venues/${encodeURIComponent(venue.id)}/do-not-contact`, {
        method: "PUT", json: { doNotContact, reason: doNotContact ? trimmed : null }
      });
      setFlagged(Boolean(saved.doNotContact));
      setReason(saved.doNotContactReason ?? "");
      setSince(saved.doNotContactAt ?? null);
      setEditing(false);
      setFeedback(doNotContact
        ? `${venue.name} is marked do not contact. Nothing will be prepared for it.`
        : `${venue.name} can be contacted again. Nothing was sent.`);
      onSaved();
    } catch (cause) {
      setError(operatorActionErrorMessage(cause,
        "Could not check whether the setting was saved. Reopen the venue to check Do not contact before trying again.", [
          ["Owner only", "Ask a band owner to clear Do not contact."],
          ["Only an owner can do that.", "Only an owner can do that. Ask a band owner to clear Do not contact."]
        ]));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(true);
  }

  return (
    <section aria-label="Do not contact" className="space-y-2 border-t border-[var(--border)] pt-3 text-sm" data-testid="venue-do-not-contact">
      {flagged ? (
        <>
          <p><Badge variant="warning">Do not contact</Badge></p>
          {reason ? <p className="text-[var(--text-secondary)]">Why: {reason}</p> : null}
          {since ? <p className="text-xs text-[var(--text-muted)]">Since {since.slice(0, 10)}</p> : null}
          <p className="text-xs text-[var(--text-muted)]">Pitches, follow-ups, replies and counters to this venue are refused. Only an owner can clear this.</p>
          {canManage && artistId ? (
            <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => void save(false)}>
              {busy ? "Saving…" : "Allow contact again"}
            </button>
          ) : null}
        </>
      ) : editing && canManage && artistId ? (
        <form className="space-y-2" onSubmit={submit}>
          <label className="block">
            <span className="sb-label">Why not contact this venue?</span>
            <textarea className="sb-input mt-1.5" name="doNotContactReason" maxLength={REASON_MAX} required value={reason}
              onChange={(event) => setReason(event.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="sb-btn-primary min-h-11" disabled={busy}>{busy ? "Saving…" : "Mark do not contact"}</button>
            <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => { setEditing(false); setError(""); }}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <p className="text-xs text-[var(--text-muted)]">Anything to this venue still waits in Approvals for you.</p>
          {canManage && artistId ? (
            <button type="button" className="sb-btn-secondary min-h-11" onClick={() => { setEditing(true); setFeedback(""); }}>
              Mark do not contact
            </button>
          ) : null}
        </>
      )}
      {feedback ? <p role="status" className="text-xs">{feedback}</p> : null}
      {error ? <p role="alert" className="text-xs text-amber-200">{error}</p> : null}
    </section>
  );
}
