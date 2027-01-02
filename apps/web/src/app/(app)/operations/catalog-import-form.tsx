"use client";

import { SurfaceCard } from "@storyboard/ui";
import { catalogImportOperatorMessage, describeCatalogImportPreview, parseLocalShowNightJson, parseLocalVaultFeedJson } from "@storyboard/shared";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch } from "@/lib/api";
import type { CatalogImportResult } from "@/lib/types";

type PreviewPayload = { vault?: unknown; showNight?: unknown };

export function CatalogImportForm({ artistId, canManage }: { artistId: string | null; canManage: boolean }) {
  const router = useRouter();
  const [vaultText, setVaultText] = useState("");
  const [showNightText, setShowNightText] = useState("");
  const [preview, setPreview] = useState<CatalogImportResult | null>(null);
  const [previewPayload, setPreviewPayload] = useState<PreviewPayload | null>(null);
  const [previewArtistId, setPreviewArtistId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const confirmedArtistId = artistId?.trim() || null;
  const controlsDisabled = busy || !canManage || !confirmedArtistId;
  const review = preview && previewArtistId === confirmedArtistId ? describeCatalogImportPreview(preview) : null;

  function updateVault(value: string) {
    if (controlsDisabled) return;
    setVaultText(value);
    setPreview(null);
    setPreviewPayload(null);
    setPreviewArtistId(null);
  }

  function updateShowNight(value: string) {
    if (controlsDisabled) return;
    setShowNightText(value);
    setPreview(null);
    setPreviewPayload(null);
    setPreviewArtistId(null);
  }

  async function readLocalFile(file: File | undefined, apply: (value: string) => void) {
    if (controlsDisabled || !file) return;
    apply(await file.text());
  }

  function parsePayload(): PreviewPayload {
    const vault = parseLocalVaultFeedJson(vaultText);
    const showNight = parseLocalShowNightJson(showNightText);
    if (vault == null && showNight == null) {
      throw new Error("Provide a local catalog JSON file, a Show Night show.json or official-set dump, or both");
    }
    return {
      ...(vault !== undefined ? { vault } : {}),
      ...(showNight !== undefined ? { showNight } : {})
    };
  }

  async function submit(dryRun: boolean) {
    if (controlsDisabled || !confirmedArtistId) return;
    setBusy(true);
    setError("");
    try {
      const payload = dryRun ? parsePayload() : previewPayload;
      if (!payload || (payload.vault == null && payload.showNight == null)
        || (!dryRun && (preview?.dryRun !== true || previewArtistId !== confirmedArtistId))) {
        throw new Error("Preview this local JSON before applying");
      }
      const result = await apiFetch<CatalogImportResult>("/songs/import", {
        method: "POST",
        artistId: confirmedArtistId,
        json: { ...payload, dryRun }
      });
      setPreview(result);
      setPreviewArtistId(confirmedArtistId);
      if (dryRun) setPreviewPayload(payload);
      else {
        setPreviewPayload(null);
        router.refresh();
      }
    } catch (err) {
      setError(catalogImportOperatorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard>
      <h2 className="font-semibold">Import catalog JSON</h2>
      <p className="mt-1 text-sm text-[var(--text-muted)]">
        Choose or paste a local catalog export in <strong>app_api.json format</strong> or a Show Night <strong>show.json</strong> or official-set dump. Preview first, then apply to save the reviewed songs and setlists in this workspace. The default import includes songs from parked projects only when the export publishes them in its default selection. Guest sets require opt-in.
      </p>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <label>
          <span className="sb-label">Catalog export (app_api.json)</span>
          <input
            aria-label="Local catalog JSON file"
            className="sb-input mt-1.5"
            type="file"
            accept=".json,application/json"
            disabled={controlsDisabled}
            onChange={(event) => void readLocalFile(event.target.files?.[0], updateVault)}
          />
          <textarea
            aria-label="Catalog JSON"
            className="sb-input mt-2 min-h-28 font-mono text-xs"
            value={vaultText}
            disabled={controlsDisabled}
            onChange={(event) => updateVault(event.target.value)}
            placeholder='{"schema_version":3,"songs":[],"setlist_ready_default_import":[]}'
          />
        </label>
        <label>
          <span className="sb-label">Show Night official set (show.json or official-set dump)</span>
          <input
            aria-label="Local Show Night file"
            className="sb-input mt-1.5"
            type="file"
            accept=".json,application/json"
            disabled={controlsDisabled}
            onChange={(event) => void readLocalFile(event.target.files?.[0], updateShowNight)}
          />
          <textarea
            aria-label="Show Night JSON"
            className="sb-input mt-2 min-h-28 font-mono text-xs"
            value={showNightText}
            disabled={controlsDisabled}
            onChange={(event) => updateShowNight(event.target.value)}
          />
        </label>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className="sb-btn-primary" disabled={controlsDisabled} onClick={() => void submit(true)}>
          Preview import
        </button>
        <button type="button" className="sb-btn-secondary" disabled={controlsDisabled || !previewPayload || preview?.dryRun !== true || previewArtistId !== confirmedArtistId} onClick={() => void submit(false)}>
          Apply import
        </button>
      </div>
      {error ? <p className="mt-3 text-sm text-red-300" role="alert">{error}</p> : null}
      {review ? (
        <div className="mt-4 rounded-lg bg-[var(--surface-subtle)] p-3 text-sm" role="status">
          <p>{review.headline}</p>
          <p className="mt-2 text-[var(--text-secondary)]">BandDuder never fetches a URL, sends a pitch, or publishes a post from an import.</p>
          {review.songTitles.length ? (
            <ul className="mt-2 list-disc pl-5 text-[var(--text-secondary)]">
              {review.songTitles.map((title) => <li key={title}>{title}</li>)}
            </ul>
          ) : <p className="mt-2 text-[var(--text-muted)]">No songs are planned from this payload.</p>}
          {review.moreSongCount ? <p className="mt-1 text-xs text-[var(--text-muted)]">+{review.moreSongCount} more planned song{review.moreSongCount === 1 ? "" : "s"}.</p> : null}
          {review.setlists.length ? (
            <ul className="mt-2 list-disc pl-5 text-[var(--text-secondary)]">
              {review.setlists.map((setlist) => (
                <li key={setlist.name}>{setlist.name} - {setlist.itemCount} item{setlist.itemCount === 1 ? "" : "s"}</li>
              ))}
            </ul>
          ) : <p className="mt-2 text-[var(--text-muted)]">No setlist is planned from this payload.</p>}
          {review.skipLines.length ? (
            <ul className="mt-2 space-y-1 text-xs text-[var(--text-muted)]">
              {review.skipLines.map((line) => <li key={line}>{line}</li>)}
            </ul>
          ) : null}
          {review.existingSkipLine ? <p className="mt-2 text-xs text-[var(--text-muted)]">{review.existingSkipLine}</p> : null}
          {review.warnings.length ? <p className="mt-2 text-xs text-[var(--text-muted)]">{review.warnings.join(" ")}</p> : null}
        </div>
      ) : null}
    </SurfaceCard>
  );
}
