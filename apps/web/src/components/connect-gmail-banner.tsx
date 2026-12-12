"use client";

import { useEffect, useState } from "react";
import { Mail } from "lucide-react";
import { apiBaseUrl, apiFetch } from "@/lib/api";

type StatusResponse = {
  googleConnection: { status: string; hasEncryptedSecrets: boolean; reconnectRequired?: boolean };
};

type GmailState = "connected" | "absent" | "reconnect";

export function gmailBannerState(conn: StatusResponse["googleConnection"]): GmailState {
  if (conn.reconnectRequired || conn.status === "reconnect_required") return "reconnect";
  return conn.status === "active" && conn.hasEncryptedSecrets ? "connected" : "absent";
}

/**
 * Owner-only, top-of-page prompt shown while this band has no working Gmail:
 * never connected, or Google signed StoryBoard out (Testing-mode apps expire
 * about every 7 days). Pitches cannot be drafted or sent until an owner
 * connects or reconnects.
 */
export function ConnectGmailBanner({ artistId, artistName }: { artistId: string; artistName: string }) {
  const [result, setResult] = useState<{ artistId: string; state: GmailState | "unavailable" } | null>(null);
  const state = result?.artistId === artistId ? result.state : null;

  useEffect(() => {
    let cancelled = false;
    apiFetch<StatusResponse>(`/integrations/status?artistId=${encodeURIComponent(artistId)}`, { cache: "no-store" })
      .then((res) => {
        if (!cancelled) setResult({ artistId, state: gmailBannerState(res.googleConnection) });
      })
      .catch(() => {
        if (!cancelled) setResult({ artistId, state: "unavailable" });
      });
    return () => {
      cancelled = true;
    };
  }, [artistId]);

  if (state === null || state === "connected") return null;
  if (state === "unavailable") {
    return (
      <p data-app-chrome role="alert" className="mb-4 rounded-lg border border-amber-500/50 bg-[var(--surface-2)] px-4 py-3 text-sm">
        StoryBoard couldn’t check Gmail for this band. Refresh this page to check again before sending a pitch.
      </p>
    );
  }
  const reconnect = state === "reconnect";

  const connectHref = `${apiBaseUrl()}/integrations/google/authorize?artistId=${encodeURIComponent(artistId)}`;
  return (
    <aside
      data-app-chrome
      data-testid="connect-gmail-banner"
      aria-label={reconnect ? "Reconnect Gmail" : "Connect Gmail"}
      className={`mb-4 flex flex-col gap-3 rounded-lg border ${reconnect ? "border-amber-500/50" : "border-cyan-500/40"} bg-[var(--surface-2)] px-4 py-3 text-sm text-[var(--text-primary)] sm:flex-row sm:items-center sm:justify-between`}
    >
      <span className="inline-flex items-start gap-2">
        <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
        <span>
          {reconnect ? (
            <>
              <strong>Reconnect Gmail for {artistName}</strong>{" "}
              <span className="text-[var(--text-secondary)]">Google signed StoryBoard out of this mailbox. Reconnect to send pitches again. Allow Gmail read access if you use reply checks.</span>
            </>
          ) : (
            <>
              <strong>Connect Gmail for {artistName}</strong>{" "}
              <span className="text-[var(--text-secondary)]">to send pitches from your mailbox. In Approvals, review the pitch and choose Approve and send.</span>
            </>
          )}
        </span>
      </span>
      <a
        href={connectHref}
        className="inline-flex min-h-11 w-full shrink-0 items-center justify-center rounded-md bg-[var(--accent)] px-4 font-semibold text-[var(--on-accent)] sm:w-auto"
      >
        {reconnect ? "Reconnect Gmail" : "Connect Gmail"}
      </a>
    </aside>
  );
}
