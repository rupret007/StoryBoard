"use client";

import { formatEpkText, type Epk } from "@storyboard/shared";
import { useState } from "react";

export function EpkActions({ epk }: { epk: Epk }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");

  async function copyText() {
    try {
      await navigator.clipboard.writeText(formatEpkText(epk));
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="sb-btn-secondary" onClick={() => window.print()}>Print / save as PDF</button>
        <button type="button" className="sb-btn-secondary" onClick={copyText}>Copy as text</button>
      </div>
      <p role="status" className="text-sm text-[var(--text-secondary)]">
        {copyState === "copied" ? "Press kit text copied." : copyState === "manual" ? "Select and copy the press kit text below." : null}
      </p>
      {copyState === "manual" ? (
        <textarea aria-label="Press kit text" className="sb-input" rows={6} readOnly value={formatEpkText(epk)} />
      ) : null}
    </div>
  );
}
