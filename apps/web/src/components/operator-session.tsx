"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { clearStoredTodayMarks } from "@/app/(app)/dashboard/today-marks";
import { apiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";

export function OperatorSession({
  email,
  memberships,
  currentArtistId
}: {
  email: string;
  memberships: { artistId: string; artistName: string }[];
  currentArtistId: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function logout() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/auth/logout", { method: "POST" });
      clearStoredTodayMarks();
      window.location.href = "/";
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Sign-out could not be confirmed. Try again.");
    } finally {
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
      {memberships.length > 1 ? (
        <label className="block text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Band
          <select
            className="mt-1 min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-[var(--surface-0)] px-2 text-sm text-[var(--text-primary)]"
            value={currentArtistId ?? memberships[0]?.artistId ?? ""}
            disabled={busy}
            onChange={(e) => void switchArtist(e.target.value)}
          >
            {memberships.map((m) => (
              <option key={m.artistId} value={m.artistId}>
                {m.artistName}
              </option>
            ))}
          </select>
        </label>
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
