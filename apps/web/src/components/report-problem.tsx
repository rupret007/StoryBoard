"use client";

import { usePathname } from "next/navigation";
import { useId, useRef, useState } from "react";
import { buildReportProblemText, reportProblemMailto } from "@/lib/report-problem";

/**
 * "Report a problem" on every signed-in page. It shows ready text with the page
 * path and the app version, to copy or to open as an email draft. It makes no
 * request of its own: copy uses the clipboard and the draft is a `mailto:` link.
 */
export function ReportProblem({ version }: { version: string }) {
  const pathname = usePathname();
  const openerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const textId = useId();
  const [status, setStatus] = useState("");
  const text = buildReportProblemText({ pathname, version });
  const mailto = reportProblemMailto(text);

  function closeReport() {
    dialogRef.current?.close();
    // close() restores focus before the queued close event. Free Space for the stage pedal immediately.
    const opener = openerRef.current;
    if (opener?.closest("[data-stage-view]")) opener.blur();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied. Paste it into a message to whoever looks after this app.");
    } catch {
      textRef.current?.select();
      setStatus("Could not copy automatically. The text is selected, so copy it by hand.");
    }
  }

  return (
    <>
      <button
        ref={openerRef}
        type="button"
        className="inline-flex min-h-11 items-center text-sm text-[var(--text-secondary)] underline underline-offset-4 hover:text-[var(--text-primary)]"
        onClick={() => {
          setStatus("");
          dialogRef.current?.showModal();
        }}
      >
        Report a problem
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault();
          closeReport();
        }}
        onClose={() => setStatus("")}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-[var(--border-strong)] bg-[var(--surface-1)] p-4 text-[var(--text-primary)] backdrop:bg-black/60"
      >
        <h2 id={titleId} className="text-base font-semibold">Report a problem</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          This text says which page and which version you are on. Nothing else from your account or your band is included.
        </p>
        <label htmlFor={textId} className="sb-label mt-3">Ready text</label>
        <textarea id={textId} ref={textRef} readOnly value={text} rows={5} className="sb-input mt-1 font-mono" />
        <p role="status" aria-live="polite" className="mt-2 min-h-5 text-sm text-[var(--text-secondary)]">{status}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className="sb-btn-primary" onClick={copy}>Copy text</button>
          {mailto ? (
            <a className="sb-btn-secondary" href={mailto}>Open email draft</a>
          ) : (
            <p className="w-full text-sm text-[var(--text-secondary)]">
              No support address is published yet, so copy the text and send it to whoever runs this app.
            </p>
          )}
          <button type="button" className="sb-btn-secondary" onClick={closeReport}>Close</button>
        </div>
      </dialog>
    </>
  );
}
