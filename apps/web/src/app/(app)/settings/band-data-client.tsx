"use client";

import { operatorActionErrorMessage } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

type DeletionStatus = {
  artistId: string;
  name: string;
  deletionRequestedAt: string | null;
  deletionScheduledFor: string | null;
  pending: boolean;
};

export function BandDataClient({ artistId }: { artistId: string }) {
  const router = useRouter();
  const [status, setStatus] = useState<DeletionStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<"request" | "cancel" | null>(null);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");

  useEffect(() => {
    let cancelled = false;
    scopedApiFetch(artistId)<DeletionStatus>("/artists/deletion")
      .then((value) => { if (!cancelled) setStatus(value); })
      .catch(() => { if (!cancelled) setLoadError("Deletion status could not be loaded. Refresh this page to try again."); });
    return () => { cancelled = true; };
  }, [artistId]);

  async function requestDeletion() {
    if (busy || confirm.trim().toLowerCase() !== "delete") return;
    setBusy("request");
    setError("");
    try {
      setStatus(await scopedApiFetch(artistId)<DeletionStatus>("/artists/deletion", { method: "POST" }));
      setConfirm("");
      router.refresh();
    } catch (err) {
      setError(operatorActionErrorMessage(err, "Could not schedule deletion. Refresh and try again."));
    } finally {
      setBusy(null);
    }
  }

  async function cancelDeletion() {
    if (busy) return;
    setBusy("cancel");
    setError("");
    try {
      setStatus(await scopedApiFetch(artistId)<DeletionStatus>("/artists/deletion/cancel", { method: "POST" }));
      router.refresh();
    } catch (err) {
      setError(operatorActionErrorMessage(err, "Could not cancel deletion. Refresh and try again."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <SurfaceCard>
        <h2 className="text-lg font-semibold text-[var(--text-primary)]">Export this band</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Download a ZIP of CSV files for this band only. Secret tokens and encrypted credentials are redacted.
        </p>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          Uploaded files are not in the ZIP. Photos, PDFs, riders and other attachments stay where you uploaded them; the ZIP only lists them.
        </p>
        <a className="sb-btn-secondary mt-4 inline-flex min-h-11 items-center" href={`/artists/export.zip?artistId=${encodeURIComponent(artistId)}`}>
          Download band export
        </a>
      </SurfaceCard>
      <SurfaceCard>
        <h2 className="text-lg font-semibold text-[var(--text-primary)]">Delete this band</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Requesting deletion starts a 14-day grace period. You can cancel until that date. After 14 days, BandDuder revokes this band's stored credentials and deletes the band's records.
        </p>
        {loadError ? <p role="alert" className="mt-3 text-sm text-red-200">{loadError}</p> : null}
        {status?.pending ? (
          <div className="mt-4 space-y-3">
            <p role="status" className="text-sm text-[var(--text-secondary)]">
              Deletion is scheduled for {status.deletionScheduledFor?.slice(0, 10)}. Other bands on this account stay unchanged.
            </p>
            <button type="button" className="sb-btn-secondary" disabled={busy != null} onClick={() => void cancelDeletion()}>
              Cancel deletion
            </button>
          </div>
        ) : status ? (
          <div className="mt-4 space-y-3">
            <label>
              <span className="sb-label">Type delete to confirm</span>
              <input className="sb-input mt-1.5" value={confirm} onChange={(event) => setConfirm(event.target.value)} />
            </label>
            <button type="button" className="sb-btn-primary" disabled={busy != null || confirm.trim().toLowerCase() !== "delete"} onClick={() => void requestDeletion()}>
              Request deletion
            </button>
          </div>
        ) : !loadError ? <p role="status" className="mt-3 text-sm">Loading deletion status…</p> : null}
        {error ? <p role="alert" className="mt-3 text-sm text-red-200">{error}</p> : null}
      </SurfaceCard>
    </div>
  );
}
