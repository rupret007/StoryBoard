"use client";

import Image from "next/image";
import { useState, type FormEvent } from "react";
import { BAND_ASSET_KINDS } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { apiFetch, type ApiFetchInit } from "@/lib/api";
import { assetDownloadUrl, assetKindLabels, type AssetKind, type BandFile } from "./asset-links";
import { validateAssetFile } from "./asset-file";

export function AssetsClient({ artistId, canManage, initialFiles }: {
  artistId: string; canManage: boolean; initialFiles: BandFile[] | null;
}) {
  const [files, setFiles] = useState(initialFiles);
  const [filter, setFilter] = useState<AssetKind | "">("");
  const [renaming, setRenaming] = useState<string>();
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save file changes.");
    } finally {
      setBusy(false);
    }
  }

  async function mutate(path: string, init: ApiFetchInit) {
    await apiFetch(path, { ...init, artistId });
    setFiles(await apiFetch<BandFile[]>("/assets", { artistId, cache: "no-store" }).catch(() => null));
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const file = fields.get("file");
    if (!(file instanceof File)) return;
    void run(async () => {
      const invalid = await validateAssetFile(file);
      if (invalid) throw new Error(invalid);
      const query = new URLSearchParams({
        kind: String(fields.get("kind")), title: title.trim() || file.name.slice(0, 120).replace(/\p{Cs}/gu, ""), filename: file.name
      });
      await mutate(`/assets?${query}`, {
        method: "POST", body: file, headers: { "Content-Type": file.type || "application/octet-stream" }
      });
      setTitle("");
      setFilter("");
      form.reset();
    });
  }

  const visible = files?.filter((file) => !filter || file.kind === filter) ?? [];
  return <div className="min-w-0 space-y-4">
    {canManage && <SurfaceCard>
      <form onSubmit={upload}>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-3">
          <label className="min-w-0">File<input className="sb-input max-w-full" name="file" type="file" required
            accept=".pdf,.png,.jpg,.jpeg,.webp" onChange={(event) => setTitle((event.target.files?.[0]?.name ?? "").slice(0, 120).replace(/\p{Cs}/gu, ""))} /></label>
          <div><label htmlFor="asset-kind">Kind</label><select id="asset-kind" className="sb-input" name="kind">
            {BAND_ASSET_KINDS.map((kind) => <option key={kind} value={kind}>{assetKindLabels[kind]}</option>)}
          </select></div>
          <label>Title<input className="sb-input" name="title" maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <button type="submit" className="sb-btn-primary justify-self-start">{busy ? "Saving…" : "Upload file"}</button>
        </fieldset>
      </form>
    </SurfaceCard>}
    {error && <p role="alert" className="[overflow-wrap:anywhere]">{error}</p>}
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filter files">
      {(["", ...BAND_ASSET_KINDS] as const).map((kind) => <button key={kind} type="button"
        className={filter === kind ? "sb-btn-primary" : "sb-btn-secondary"}
        aria-pressed={filter === kind} onClick={() => setFilter(kind)}>{kind ? assetKindLabels[kind] : "All files"}</button>)}
    </div>
    {files === null ? <p role="status">Files could not be loaded. <button className="underline" disabled={busy} onClick={() => void run(async () => {
      setFiles(await apiFetch<BandFile[]>("/assets", { artistId, cache: "no-store" }));
    })}>Retry</button></p>
      : files.length === 0 ? <p>No files yet. Upload your stage plot and input list so every show has them.</p>
      : visible.length === 0 ? <p>No files of this kind.</p> : null}
    <ul className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {visible.map((file) => <li key={file.id} className="min-w-0">
        <SurfaceCard>
          {file.mimeType.startsWith("image/") && <Image alt="" unoptimized width={160} height={96}
            className="mb-2 h-24 max-w-full object-contain" src={assetDownloadUrl(artistId, file.id, true)} />}
          <h2 className="font-semibold [overflow-wrap:anywhere]">{file.title}</h2>
          <p className="my-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded-full border px-2 py-0.5">{assetKindLabels[file.kind]}</span>
            <span>{new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(file.byteSize / (file.byteSize >= 1024 ? 1024 : 1))} {file.byteSize >= 1024 ? "KB" : "B"}</span>
            <time dateTime={file.createdAt}>{new Date(file.createdAt).toLocaleDateString("en", { timeZone: "UTC" })}</time>
          </p>
          <div className="flex flex-wrap gap-3">
            <a className="inline-flex min-h-11 items-center px-2 underline" href={assetDownloadUrl(artistId, file.id)}>Download</a>
            {canManage && <>
              <button type="button" className="inline-flex min-h-11 items-center px-2 underline" disabled={busy} onClick={() => setRenaming(file.id)}>Rename</button>
              <button type="button" className="inline-flex min-h-11 items-center px-2 underline" disabled={busy} onClick={() => {
                if (window.confirm(`Delete "${file.title}"?`)) void run(() => mutate(`/assets/${file.id}`, { method: "DELETE" }));
              }}>Delete</button>
            </>}
          </div>
          {canManage && renaming === file.id && <form className="mt-2 space-y-2" onSubmit={(event) => {
            event.preventDefault();
            const newTitle = new FormData(event.currentTarget).get("title");
            void run(async () => {
              await mutate(`/assets/${file.id}`, { method: "PATCH", json: { title: newTitle } });
              setRenaming(undefined);
            });
          }}>
            <label>New title<input className="sb-input" name="title" required maxLength={120} defaultValue={file.title} /></label>
            <div className="flex flex-wrap gap-2">
              <button className="sb-btn-primary" disabled={busy}>Save title</button>
              <button className="sb-btn-secondary" type="button" onClick={() => setRenaming(undefined)}>Cancel</button>
            </div>
          </form>}
        </SurfaceCard>
      </li>)}
    </ul>
  </div>;
}
