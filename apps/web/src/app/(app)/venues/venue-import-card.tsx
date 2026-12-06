"use client";

import { operatorActionErrorMessage, VENUE_IMPORT_MAX_ROWS, type VenueImportField, type VenueImportResult } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { scopedApiFetch } from "@/lib/api";
import { parseCsv } from "./parse-csv";

const columns = [
  ["name", "Venue name", "venuename", "venue", "room", "locationname"],
  ["city", "City", "venuecity", "town"],
  ["state", "State / region", "region", "province", "stateprovince"],
  ["capacity", "Capacity", "venuecapacity", "roomcapacity"],
  ["website", "Website", "websiteurl", "venuewebsite", "web"],
  ["bookingEmail", "Booking email", "contactemail", "email"],
  ["bookingUrl", "Booking URL", "bookinglink", "applyurl", "applicationurl"],
  ["contactName", "Contact name", "bookingcontact", "contact", "fullname"],
  ["contactKind", "Contact kind", "contacttype"],
  ["notes", "Notes", "venuenotes", "comments"]
] as const satisfies readonly (readonly [VenueImportField, string, ...string[]])[];

const statusLabels = {
  create: "Create",
  skip_duplicate: "Skip duplicate",
  invalid: "Invalid"
};
const contactKindLabels = {
  general: "General",
  promoter: "Promoter",
  venue_staff: "Venue staff"
};
const maxBytes = 1_048_576;
const csvSizeError = "Split this CSV into smaller files. The request limit is 1 MB.";
const tooLarge = (text: string) => text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes;
const headerKey = (label: string) => label.toLowerCase().replace(/[^a-z0-9]/g, "");

type MappedRow = Partial<Record<VenueImportField, string | number>>;

function invalidRowCopy(reason: string) {
  const field = reason.split(":", 1)[0];
  switch (field) {
    case "contactKind": return "Check the contact kind against the sample file and preview again.";
    case "bookingEmail": return "Enter a valid booking email or leave it blank, then preview again.";
    case "bookingUrl":
    case "website": return "Enter a full website address or leave it blank, then preview again.";
    case "capacity": return "Enter a whole number for capacity or leave it blank, then preview again.";
    default: {
      const column = columns.find(([key]) => key === field);
      return column
        ? `Check ${column[1].toLowerCase()} in this row and preview again.`
        : "Check this row against the sample file and preview again.";
    }
  }
}

export function VenueImportCard({ artistId }: { artistId: string }) {
  const router = useRouter();
  const [source, setSource] = useState("");
  const [mapping, setMapping] = useState<Partial<Record<VenueImportField, number>>>({});
  const [preview, setPreview] = useState<{ artistId: string; rows: MappedRow[]; result: VenueImportResult } | null>(null);
  const [busy, setBusy] = useState<"file" | "preview" | "import" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const reviewed = preview?.artistId === artistId ? preview : null;

  const csv = useMemo(() => {
    if (!source.trim()) return null;
    try {
      if (tooLarge(source)) throw new Error(csvSizeError);
      const [header, ...rows] = parseCsv(source);
      if (!header || !rows.length) throw new Error("Include a header row and at least one venue.");
      if (rows.length > VENUE_IMPORT_MAX_ROWS) {
        throw new Error(`Use at most ${VENUE_IMPORT_MAX_ROWS} venue rows per import.`);
      }
      if (rows.some((row) => row.slice(header.length).some((value) => value.trim()))) {
        throw new Error("A CSV record has values beyond the header columns. Check for unquoted commas or add column headers.");
      }
      return { header, rows, keys: header.map(headerKey) };
    } catch (err) {
      const message = (err as Error).message;
      return { error: /^(?:Unexpected|Unclosed)/.test(message)
        ? `${message} Fix the quotation marks in that row or choose another file.`
        : message };
    }
  }, [source]);

  const mappedColumns = columns.map(([field, label, ...aliases]) => ({
    field, label,
    index: mapping[field] ?? [headerKey(field), ...aliases]
      .map((alias) => csv?.keys?.indexOf(alias) ?? -1).find((index) => index >= 0) ?? -1
  }));
  const canPreview = csv?.rows && mappedColumns
    .filter(({ field }) => field === "name" || field === "city")
    .every(({ index }) => index >= 0);

  function resetPreview() {
    setPreview(null);
    setError("");
    setNotice("");
  }

  function changeSource(value: string) {
    setSource(value);
    setMapping({});
    resetPreview();
  }

  async function readFile(file: File) {
    changeSource("");
    if (file.size > maxBytes) {
      setError(csvSizeError);
      return;
    }
    setBusy("file");
    try {
      setSource(await file.text());
    } catch {
      setError("Could not read this file. Choose the CSV again or paste its contents below.");
    } finally {
      setBusy(null);
    }
  }

  async function submit(dryRun: boolean) {
    if (busy || !canPreview) return;
    const json = dryRun ? {
      dryRun,
      rows: csv.rows.map((row): MappedRow => Object.fromEntries(mappedColumns.flatMap(({ field, index }) => {
        const value = row[index]?.trim() ?? "";
        if (!value) return [];
        return [[field, field === "capacity" && /^\d+$/.test(value) ? Number(value) : value]];
      })))
    } : reviewed?.result.createCount ? {
      dryRun,
      rows: reviewed.rows,
      expectedPlanHash: reviewed.result.planHash
    } : null;
    if (!json) return;
    resetPreview();
    // Leave room for the review hash when checking the preview's request size.
    const applyJson = dryRun ? { ...json, dryRun: false, expectedPlanHash: "0".repeat(64) } : json;
    if (tooLarge(JSON.stringify(applyJson))) {
      setError(csvSizeError);
      return;
    }
    setBusy(dryRun ? "preview" : "import");
    try {
      const result = await scopedApiFetch(artistId)<VenueImportResult>("/venues/import", { method: "POST", json });
      if (dryRun) {
        setPreview({ artistId, rows: json.rows, result });
      } else {
        const { createCount, contactCount } = result;
        setNotice(`Imported ${createCount} ${createCount === 1 ? "venue" : "venues"} and ${contactCount} linked ${contactCount === 1 ? "contact" : "contacts"}.`);
        router.refresh();
      }
    } catch (err) {
      setError(operatorActionErrorMessage(err, dryRun
        ? "Could not preview the import. Check the required columns and choose Preview import again."
        : "Could not check whether the venues were imported. Refresh the page and check the venue list before previewing the file again.", [
          ["The import plan changed. Preview the CSV again.", "The venue list changed. Choose Preview import again and review the updated list."],
          [/request.*(?:too large|exceeds)/i, csvSizeError]
        ]));
    } finally {
      setBusy(null);
    }
  }

  const previewColumns = mappedColumns.filter(({ index }) => index >= 0);
  return (
    <SurfaceCard id="import-venues">
      <h2 className="text-sm font-semibold text-[var(--text-primary)]">Import CSV</h2>
      <p className="mt-1 text-sm text-[var(--text-muted)]">
        Import up to {VENUE_IMPORT_MAX_ROWS} venues with their booking contacts. Include a header row.
        {" "}<a className="text-[var(--accent)] underline inline-flex min-h-11 items-center" href="/sample-venues.csv" download>Download sample CSV</a>
      </p>
      <fieldset disabled={busy != null} className="mt-4 min-w-0 space-y-4">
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
            <textarea className="sb-input mt-1.5" rows={3} value={source} onChange={(event) => changeSource(event.target.value)} />
          </label>
        </div>
        {csv?.header ? (
          <>
            <h3 className="text-sm font-semibold">Map CSV columns</h3>
            <p className="text-sm text-[var(--text-muted)]">You can include general contacts, promoters, and venue staff. See the sample file for the format.</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {mappedColumns.map(({ field, label, index }) => (
                <label key={field} className="min-w-0">
                  <span className="sb-label">{label}{field === "name" || field === "city" ? " (required)" : ""}</span>
                  <select className="sb-input mt-1.5" value={index} onChange={(event) => {
                    setMapping({ ...mapping, [field]: Number(event.target.value) });
                    resetPreview();
                  }}>
                    <option value={-1}>Select a column</option>
                    {csv.header.map((value, column) => (
                      <option key={column} value={column}>{column + 1}. {value.trim() || "Untitled column"}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <button type="button" className="sb-btn-secondary" disabled={!canPreview} onClick={() => void submit(true)}>
              Preview import
            </button>
          </>
        ) : null}
        {reviewed ? (
          <div className="space-y-3">
            <div className="max-h-96 overflow-auto" tabIndex={0} role="region" aria-label="CSV import preview">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-[var(--surface-2)]">
                  <tr>
                    {["Row", "Plan", ...previewColumns.map(({ label }) => label)].map((label) => (
                      <th key={label} scope="col" className="px-3 py-2">{label}</th>
                    ))}
                    {reviewed.result.contactCount > 0 ? <th scope="col" className="px-3 py-2">Contact to create</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {reviewed.result.rows.map((plan, index) => (
                    <tr key={index} className="border-b border-[var(--border)] align-top">
                      <td className="px-3 py-2">{index + 1}</td>
                      <td className="min-w-40 px-3 py-2">
                        {statusLabels[plan.status]}
                        {plan.status === "invalid" ? ` — ${invalidRowCopy(plan.reason)}` : null}
                        {plan.status === "skip_duplicate" ? ` — ${plan.reason}` : null}
                      </td>
                      {previewColumns.map(({ field }) => (
                        <td key={field} className="max-w-60 break-words px-3 py-2">{reviewed.rows[index]?.[field] ?? "—"}</td>
                      ))}
                      {reviewed.result.contactCount > 0 ? (
                        <td className="min-w-40 max-w-60 break-words px-3 py-2">
                          {plan.status === "create" && plan.contact ? (
                            <>
                              <div>{plan.contact.fullName}</div>
                              <div>{contactKindLabels[plan.contact.contactKind]}</div>
                              {plan.contact.email ? <div>{plan.contact.email}</div> : null}
                            </>
                          ) : "—"}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {reviewed.result.createCount ? (
              <button type="button" className="sb-btn-primary" onClick={() => void submit(false)}>
                Import {reviewed.result.createCount} {reviewed.result.createCount === 1 ? "venue" : "venues"}
                {" and "}{reviewed.result.contactCount} linked {reviewed.result.contactCount === 1 ? "contact" : "contacts"}
              </button>
            ) : <p role="status">No new venues to import. Check the rows above or choose another file.</p>}
          </div>
        ) : null}
      </fieldset>
      {busy ? <p role="status" className="mt-3 text-sm">{busy === "file" ? "Reading CSV…" : busy === "preview" ? "Checking rows…" : "Importing venues…"}</p> : null}
      {error || csv?.error ? <p role="alert" className="mt-3 text-sm text-red-200">{error || csv?.error}</p> : null}
      {notice ? <p role="status" className="mt-3 text-sm text-emerald-200">{notice}</p> : null}
    </SurfaceCard>
  );
}
