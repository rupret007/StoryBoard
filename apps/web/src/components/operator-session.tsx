"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { clearStoredTodayMarks } from "@/app/(app)/dashboard/today-marks";
import { apiFetch } from "@/lib/api";
import { resetAnalytics } from "@/lib/observability/analytics";
import { captureBandEvent } from "@/lib/observability/band-events";
import { clearAllCachedStageSetlists } from "@/lib/stage-setlist-cache";

export function BandSwitcher({
  memberships,
  currentArtistId,
  busy: busyProp = false,
  onSwitch
}: {
  memberships: { artistId: string; artistName: string }[];
  currentArtistId: string | null;
  busy?: boolean;
  onSwitch?: (artistId: string) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caption = memberships.length === 2
    ? `${memberships[0]?.artistName ?? "Band"} ↔ ${memberships[1]?.artistName ?? "Band"}`
    : "Band";

  async function switchArtist(artistId: string) {
    if (onSwitch) {
      onSwitch(artistId);
      return;
    }
    if (artistId === currentArtistId) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/auth/session/artist", { method: "POST", json: { artistId } });
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not switch bands");
    } finally {
      setBusy(false);
    }
  }

  return (
    <label className="block min-w-0 overflow-hidden text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
      <span className="block truncate" title={caption}>{caption}</span>
      <select
        aria-label="Band"
        className="mt-1 min-h-11 w-full min-w-0 max-w-full rounded-lg border border-[var(--control-border)] bg-[var(--surface-0)] px-2 text-sm font-medium normal-case tracking-normal text-[var(--text-primary)]"
        value={currentArtistId ?? memberships[0]?.artistId ?? ""}
        disabled={busy || busyProp}
        onChange={(event) => void switchArtist(event.target.value)}
      >
        {memberships.map((membership) => (
          <option key={membership.artistId} value={membership.artistId}>
            {membership.artistName}
          </option>
        ))}
      </select>
      {error ? <span role="alert" className="mt-1 block text-xs font-medium normal-case tracking-normal text-rose-300">{error}</span> : null}
    </label>
  );
}

export function OperatorSession({
  email,
  memberships,
  currentArtistId,
  showBandSwitcher = true
}: {
  email: string;
  memberships: { artistId: string; artistName: string }[];
  currentArtistId: string | null;
  showBandSwitcher?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function logout() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/auth/logout", { method: "POST" });
      resetAnalytics();
      clearStoredTodayMarks();
      window.location.href = "/";
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign-out could not be confirmed. Try again.");
    } finally {
      clearAllCachedStageSetlists();
      setBusy(false);
    }
  }

  async function switchArtist(artistId: string) {
    if (artistId === currentArtistId) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/auth/session/artist", {
        method: "POST",
        json: { artistId }
      });
      captureBandEvent("band_switched", { surface: "workspace", action: "switch" });
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not switch bands");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-[var(--border)] px-4 py-3">
      <p className="truncate text-xs text-[var(--text-muted)]" title={email}>
        {email}
      </p>
      {showBandSwitcher && memberships.length > 1 ? (
        <BandSwitcher memberships={memberships} currentArtistId={currentArtistId} busy={busy} onSwitch={switchArtist} />
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void logout()}
        className="inline-flex min-h-11 items-center text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] disabled:opacity-50"
      >
        Sign out
      </button>
    </div>
  );
}
