"use client";

import { enrichMusicEvent, formatJsonLd, type MusicEventDetails, type MusicEventJsonLd, type MusicGroupJsonLd } from "@storyboard/shared";
import { useState } from "react";

const fields = [
  { key: "organizerName", label: "Organizer name", type: "text" },
  { key: "organizerUrl", label: "Organizer website", type: "url" },
  { key: "ticketUrl", label: "Ticket link", type: "url" },
  { key: "price", label: "Public admission price", type: "text" },
  { key: "currency", label: "Currency code", type: "text" }
] as const;

export function JsonLdExport({ data }: { data: MusicEventJsonLd | MusicGroupJsonLd }) {
  const [details, setDetails] = useState<MusicEventDetails>({});
  const [notice, setNotice] = useState("");
  const isEvent = data["@type"] === "MusicEvent";
  const filename = isEvent ? "music-event.jsonld" : "music-group.jsonld";

  let json = "";
  let error = "";
  try {
    json = formatJsonLd(isEvent ? enrichMusicEvent(data, details) : data);
  } catch (cause) {
    error = cause instanceof Error ? cause.message : "Check the export details.";
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(`<script type="application/ld+json">\n${json}\n</script>`);
      setNotice("Snippet copied.");
    } catch {
      setNotice("Select and copy the snippet below.");
    }
  }

  return (
    <details className="space-y-3 rounded-lg border border-[var(--border-subtle)] p-4">
      <summary className="flex min-h-11 cursor-pointer list-none items-center font-semibold">
        {isEvent ? "Export show structured data" : "Export band structured data"}
      </summary>
      <p className="text-sm text-[var(--text-secondary)]">
        {isEvent
          ? "Use this on the show’s own public page. Check that the page shows the same details before publishing."
          : "Use this on the band’s public profile page."}
      </p>
      {isEvent ? (
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium">Optional details for this export</legend>
          {fields.map(({ key, label, type }) => (
            <label key={key} className="min-w-0 space-y-1 text-sm">
              <span>{label}</span>
              <input
                className="sb-input min-h-11 w-full"
                type={type}
                inputMode={key === "price" ? "decimal" : undefined}
                value={details[key] ?? ""}
                onChange={(event) => {
                  setNotice("");
                  setDetails({ ...details, [key]: event.target.value });
                }}
              />
            </label>
          ))}
        </fieldset>
      ) : null}
      {error ? <p role="alert" className="text-sm text-amber-100">{error}</p> : (
        <>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="sb-btn-secondary min-h-11" onClick={() => void copy()}>Copy snippet</button>
            <a className="sb-btn-secondary inline-flex min-h-11 items-center"
              href={`data:application/ld+json;charset=utf-8,${encodeURIComponent(json)}`} download={filename}>
              Download JSON-LD
            </a>
          </div>
          <textarea
            className="sb-input w-full font-mono text-xs"
            rows={8}
            aria-label="JSON-LD snippet"
            readOnly
            value={`<script type="application/ld+json">\n${json}\n</script>`}
          />
        </>
      )}
      {notice ? <p role="status" className="text-sm">{notice}</p> : null}
    </details>
  );
}
