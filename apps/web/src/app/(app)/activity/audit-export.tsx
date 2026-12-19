"use client";

import { SurfaceCard } from "@storyboard/ui";
import { useState, type FormEvent } from "react";
import { publicApiBaseUrl } from "@/lib/api";

export function AuditExport({ artistId }: { artistId: string }) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const format = fields.get("format") === "json" ? "json" : "csv";
    const from = String(fields.get("from") ?? "");
    const to = String(fields.get("to") ?? "");
    if (from && to && from > to) {
      setFeedback({ message: "Choose an end date on or after the start date.", error: true });
      return;
    }

    const query = new URLSearchParams({ format });
    if (from) query.set("from", from);
    if (to) query.set("to", to);
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch(`${publicApiBaseUrl()}/audit-events/export?${query}`, {
        credentials: "include",
        headers: { "x-artist-id": artistId },
        cache: "no-store"
      });
      if (!response.ok) throw new Error(`Export returned ${response.status}`);

      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `audit-log.${format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      setFeedback({ message: response.headers.get("x-audit-truncated") === "true"
        ? "Download started with the newest 10,000 events. Choose a smaller date range to export earlier events."
        : "Download started." });
    } catch {
      setFeedback({ message: "Activity could not be downloaded. Try again.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard id="activity-export" className="min-w-0 scroll-mt-20">
      <section aria-labelledby="audit-export-heading" className="space-y-3">
        <h2 id="audit-export-heading" className="text-lg font-semibold">Export activity</h2>
        <p className="text-sm text-[var(--text-muted)]">Emails and phone numbers are masked. Only this band&apos;s events are included.</p>
        <form onSubmit={download} className="grid min-w-0 items-end gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className="grid min-w-0 gap-1 text-sm">
            Format
            <select name="format" defaultValue="csv" className="sb-select min-w-0">
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-sm">
            From date (UTC)
            <input type="date" name="from" className="sb-input min-w-0" />
          </label>
          <label className="grid min-w-0 gap-1 text-sm">
            To date (UTC)
            <input type="date" name="to" className="sb-input min-w-0" />
          </label>
          <button type="submit" className="sb-btn-primary" disabled={busy}>{busy ? "Preparing export…" : "Download activity"}</button>
        </form>
        {feedback && <p role={feedback.error ? "alert" : "status"} className="text-sm">{feedback.message}</p>}
      </section>
    </SurfaceCard>
  );
}
