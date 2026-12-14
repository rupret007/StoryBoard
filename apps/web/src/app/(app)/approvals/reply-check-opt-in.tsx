"use client";

import { useState } from "react";
import { publicApiBaseUrl, scopedApiFetch } from "@/lib/api";
import type { BookingReplySettings } from "@/lib/types";

export type ReplyCheckSettings = Pick<BookingReplySettings, "syncEnabled" | "deploymentEnabled" | "scopeReady" | "reconnectRequired"> & {
  hasSentPitch?: boolean;
};

export function ReplyCheckOptIn({ artistId, settings }: { artistId: string; settings: ReplyCheckSettings }) {
  const [updatedSettings, setUpdatedSettings] = useState<ReplyCheckSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = updatedSettings ?? settings;
  const ready = current.deploymentEnabled && current.scopeReady;
  const enabled = ready && current.syncEnabled;
  const gmailUrl = `${publicApiBaseUrl()}/integrations/google/authorize?artistId=${encodeURIComponent(artistId)}&access=inbox_read`;

  async function enable() {
    if (!ready || enabled || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await scopedApiFetch(artistId)<BookingReplySettings>("/booking-replies/settings", {
        method: "PATCH", json: { syncEnabled: true }
      });
      setUpdatedSettings(saved);
      if (saved.deploymentEnabled && saved.scopeReady && !saved.syncEnabled) {
        setError("Reply checks are still off. Refresh Approvals before trying again.");
      }
    } catch (cause) {
      const status = cause && typeof cause === "object" && "status" in cause ? cause.status : undefined;
      if (status === 400) {
        setUpdatedSettings({ ...current, scopeReady: false, reconnectRequired: true });
      } else if (status === 401) {
        setError("Your StoryBoard session ended. Refresh Approvals to sign in again.");
      } else if (status === 403) {
        setError("Ask an owner of this band to turn on reply checks.");
      } else if (status === 429) {
        setError("Wait a minute, then refresh Approvals before trying again.");
      } else if (status === 503) {
        setError("Refresh Approvals to check whether reply checks are available. Check Gmail for replies for now.");
      } else {
        setError("StoryBoard couldn’t confirm whether reply checks turned on. Refresh Approvals to check before trying again.");
      }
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
      {!current.deploymentEnabled ? (
        <p className="text-sm">Ask the person who runs StoryBoard to enable reply checks. Check Gmail for replies for now.</p>
      ) : null}
      {current.deploymentEnabled && !current.scopeReady ? (
        <>
          <p className="text-sm">Give StoryBoard permission to read Gmail, then return to Approvals and choose Turn on reply checks.</p>
          <a className="sb-btn-primary inline-flex min-h-11 items-center" href={gmailUrl}>
            {current.reconnectRequired ? "Reconnect Gmail" : "Connect Gmail"}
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
