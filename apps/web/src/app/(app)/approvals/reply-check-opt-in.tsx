"use client";

import { useState } from "react";
import { publicApiBaseUrl, scopedApiFetch } from "@/lib/api";
import type { BookingReplySettings } from "@/lib/types";

export type ReplyCheckSettings = Pick<BookingReplySettings, "syncEnabled" | "deploymentEnabled" | "scopeReady" | "reconnectRequired"> & {
  hasSentPitch?: boolean;
};

export function ReplyCheckOptIn({ artistId, settings }: { artistId: string; settings: ReplyCheckSettings }) {
  const [enabledHere, setEnabledHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = settings.deploymentEnabled && settings.scopeReady;
  const enabled = ready && (settings.syncEnabled || enabledHere);
  const gmailUrl = `${publicApiBaseUrl()}/integrations/google/authorize?artistId=${encodeURIComponent(artistId)}`;

  async function enable() {
    if (!ready || enabled || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await scopedApiFetch(artistId)<BookingReplySettings>("/booking-replies/settings", {
        method: "PATCH", json: { syncEnabled: true }
      });
      if (saved.syncEnabled && saved.scopeReady && saved.deploymentEnabled) {
        setEnabledHere(true);
      } else {
        setError("Reply checks are still off. Reload Approvals to check your Gmail connection.");
      }
    } catch {
      setError("StoryBoard couldn't turn on reply checks. Try again. If it still fails, reload Approvals to check your Gmail connection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside aria-label="Reply checks" className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
      <p className="font-semibold">Reply checks</p>
      <p className="text-sm text-[var(--text-secondary)]">
        Reply checks read replies in the Gmail threads StoryBoard started for this band's pitches.
      </p>
      {enabled ? (
        <p className="text-sm" role="status">Reply checks are on for this band. <a className="underline" href="/booking-inbox">Open Booking inbox</a></p>
      ) : null}
      {!settings.deploymentEnabled ? (
        <p className="text-sm">Ask the person who runs StoryBoard to enable reply checks. Check Gmail for replies for now.</p>
      ) : null}
      {settings.deploymentEnabled && !settings.scopeReady ? (
        <>
          <p className="text-sm">Grant Gmail read access, then reopen Approvals to turn on reply checks.</p>
          <a className="sb-btn-primary inline-flex min-h-11 items-center" href={gmailUrl}>
            {settings.reconnectRequired ? "Reconnect Gmail" : "Connect Gmail"}
          </a>
        </>
      ) : null}
      {ready && !enabled ? (
        <button type="button" className="sb-btn-primary min-h-11" disabled={busy} onClick={() => void enable()}>
          {busy ? "Turning on reply checks…" : "Turn on reply checks"}
        </button>
      ) : null}
      {error ? <p className="text-sm text-rose-200" role="alert">{error}</p> : null}
    </aside>
  );
}
