"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle, X } from "lucide-react";
import { googleConnectNotice, type GoogleConnectNotice } from "@storyboard/shared";

/**
 * Shows the result of a Gmail connect once, right after Google sends the owner
 * back, then removes the query from the address bar so a refresh does not
 * repeat it.
 */
export function GoogleConnectNoticeBanner() {
  const [notice, setNotice] = useState<GoogleConnectNotice | null>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    const next = googleConnectNotice({
      connected: url.searchParams.get("googleConnected"),
      error: url.searchParams.get("googleError"),
      inboxReading: url.searchParams.get("inboxReading")
    });
    if (!next) return;
    setNotice(next);
    url.searchParams.delete("googleConnected");
    url.searchParams.delete("googleError");
    url.searchParams.delete("inboxReading");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  if (!notice) return null;
  const success = notice.tone === "success";
  const Icon = success ? CheckCircle2 : AlertTriangle;
  return (
    <aside
      data-app-chrome
      data-testid="google-connect-notice"
      role={success ? "status" : "alert"}
      className={`mb-4 flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm text-[var(--text-primary)] bg-[var(--surface-2)] ${success ? "border-emerald-500/40" : "border-amber-500/50"}`}
    >
      <span className="inline-flex items-start gap-2">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${success ? "text-emerald-400" : "text-amber-300"}`} aria-hidden="true" />
        <span>
          <strong>{notice.title}.</strong> <span className="text-[var(--text-secondary)]">{notice.detail}</span>
        </span>
      </span>
      <button
        type="button"
        onClick={() => setNotice(null)}
        aria-label="Dismiss"
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </aside>
  );
}
