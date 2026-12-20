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
  currentArtistId
}: {
  memberships: { artistId: string; artistName: string }[];
  currentArtistId: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bandName = memberships.find((band) => band.artistId === currentArtistId)?.artistName
    ?? memberships[0]?.artistName ?? "Choose a band";

  async function switchArtist(artistId: string) {
    if (artistId === currentArtistId) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/auth/session/artist", { method: "POST", json: { artistId } });
      captureBandEvent("band_switched", { surface: "workspace", action: "switch" });
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not switch bands");
    } finally {
      setBusy(false);
    }
  }

  if (memberships.length < 2) {
    return <span className="min-w-0 flex-1 truncate font-semibold" title={bandName}>{bandName}</span>;
  }
  return (
    <label className="block min-w-0 flex-1">
      <select
        aria-label="Band"
        title={bandName}
        className="min-h-11 w-full min-w-0 truncate rounded-lg bg-[var(--surface-1)] px-2 text-base font-semibold text-[var(--text-primary)]"
        value={currentArtistId ?? memberships[0]?.artistId ?? ""}
        disabled={busy}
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

export function OperatorSession({ email }: { email: string }) {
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

  return (
    <div className="space-y-2 border-t border-[var(--border)] px-4 py-3">
      <p className="truncate text-xs text-[var(--text-muted)]" title={email}>
        {email}
      </p>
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
