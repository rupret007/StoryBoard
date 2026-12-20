"use client";

import { CSV_IMPORT_MAX_ROWS, operatorActionErrorMessage, type CsvImportResult } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

const kinds = [
  {
    id: "venues",
    label: "Venues",
    path: "/venues/import",
    sample: "/sample-venues.csv",
    hint: "Required columns: name, city. Optional booking contact columns create linked contacts."
  },
  {
    id: "contacts",
    label: "Contacts",
    path: "/contacts/import",
    sample: "/sample-contacts.csv",
    hint: "Required column: fullName. Optional venueName and venueCity must match a venue already in this band."
  },
  {
    id: "songs",
    label: "Songs",
    path: "/songs/import-csv",
    sample: "/sample-songs.csv",
    hint: "Required column: title. Duplicate titles in this band are skipped."
  }
] as const;

const maxBytes = 1_048_576;
const csvSizeError = "Split this CSV into smaller files. The request limit is 1 MB.";

export function SetupCsvImport({ artistId }: { artistId: string }) {
  const router = useRouter();
  const [kindId, setKindId] = useState<(typeof kinds)[number]["id"]>("venues");
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<{ artistId: string; csv: string; result: CsvImportResult } | null>(null);
  const [busy, setBusy] = useState<"file" | "preview" | "import" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const kind = kinds.find((item) => item.id === kindId) ?? kinds[0];
  const reviewed = preview?.artistId === artistId && preview.csv === csv ? preview : null;

  function reset() {
    setPreview(null);
    setError("");
    setNotice("");
  }

  async function readFile(file: File) {
    setCsv("");
    reset();
    if (file.size > maxBytes) {
      setError(csvSizeError);
      return;
    }
    setBusy("file");
    try {
      setCsv(await file.text());
    } catch {
      setError("Could not read this file. Choose the CSV again or paste its contents below.");
    } finally {
      setBusy(null);
    }
  }

  async function submit(dryRun: boolean) {
    if (busy || !csv.trim()) return;
    if (csv.length > maxBytes) {
      setError(csvSizeError);
      return;
    }
    const json = dryRun
      ? { dryRun: true as const, csv }
      : reviewed?.result.createCount
        ? { dryRun: false as const, csv, expectedPlanHash: reviewed.result.planHash }
        : null;
    if (!json) return;
    reset();
    setBusy(dryRun ? "preview" : "import");
    try {
      const result = await scopedApiFetch(artistId)<CsvImportResult>(kind.path, { method: "POST", json });
      if (dryRun) setPreview({ artistId, csv, result });
      else {
        setNotice(`Imported ${result.createCount} ${result.createCount === 1 ? kind.label.slice(0, -1).toLowerCase() : kind.label.toLowerCase()}.`);
        setCsv("");
        router.refresh();
      }
    } catch (err) {
      setError(operatorActionErrorMessage(err, dryRun
        ? "Could not preview the import. Check the header row and choose Preview import again."
        : "Could not check whether the rows were imported. Refresh the page and preview the file again.", [
          ["The import plan changed. Preview the CSV again.", "The list changed. Choose Preview import again and review the updated list."],
          [/request.*(?:too large|exceeds)/i, csvSizeError]
        ]));
    } finally {
      setBusy(null);
    }
  }

  return (
    <SurfaceCard>
      <h2 className="text-lg font-semibold text-[var(--text-primary)]">Import CSV</h2>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">
        Preview venues, contacts, or songs before they are saved to this band. Duplicate rows stay in this band and are skipped.
        Up to {CSV_IMPORT_MAX_ROWS} rows per file.
      </p>
      <fieldset disabled={busy != null} className="mt-4 min-w-0 space-y-4">
        <label>
          <span className="sb-label">What to import</span>
          <select className="sb-select mt-1.5" value={kind.id} onChange={(event) => {
            setKindId(event.target.value as typeof kindId);
            reset();
          }}>
            {kinds.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <p className="text-sm text-[var(--text-muted)]">
          {kind.hint}{" "}
          <a className="text-[var(--accent)] underline inline-flex min-h-11 items-center" href={kind.sample} download>
            Download sample CSV
          </a>
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label>
            <span className="sb-label">Choose CSV file</span>
            <input type="file" accept=".csv,text/csv" className="sb-input mt-1.5" onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void readFile(file);
            }} />
          </label>
          <label>
            <span className="sb-label">Or paste CSV</span>
            <textarea className="sb-input mt-1.5" rows={4} value={csv} onChange={(event) => {
              setCsv(event.target.value);
              reset();
            }} />
          </label>
        </div>
        <button type="button" className="sb-btn-secondary" disabled={!csv.trim()} onClick={() => void submit(true)}>
          Preview import
        </button>
        {reviewed ? (
          <div className="space-y-3">
            <div className="max-h-96 overflow-auto" tabIndex={0} role="region" aria-label="CSV import preview">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-[var(--surface-2)]">
                  <tr>
                    <th scope="col" className="px-3 py-2">Row</th>
                    <th scope="col" className="px-3 py-2">Plan</th>
                  </tr>
                </thead>
                <tbody>
                  {reviewed.result.rows.map((row, index) => (
                    <tr key={index} className="border-b border-[var(--border)] align-top">
                      <td className="px-3 py-2">{index + 1}</td>
                      <td className="min-w-40 px-3 py-2">
                        {row.status === "create" ? "Create" : row.status === "skip_duplicate" ? "Skip duplicate" : "Invalid"}
                        {row.status !== "create" ? ` - ${row.reason}` : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {reviewed.result.createCount ? (
              <button type="button" className="sb-btn-primary" onClick={() => void submit(false)}>
                Import {reviewed.result.createCount} {reviewed.result.createCount === 1 ? "row" : "rows"}
              </button>
            ) : <p role="status">No new rows to import. Check the preview or choose another file.</p>}
          </div>
        ) : null}
      </fieldset>
      {busy ? <p role="status" className="mt-3 text-sm">{busy === "file" ? "Reading CSV…" : busy === "preview" ? "Checking rows…" : "Importing rows…"}</p> : null}
      {error ? <p role="alert" className="mt-3 text-sm text-red-200">{error}</p> : null}
      {notice ? <p role="status" className="mt-3 text-sm text-emerald-200">{notice}</p> : null}
    </SurfaceCard>
  );
}
