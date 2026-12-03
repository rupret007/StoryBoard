"use client";

import { useEffect, useState } from "react";
import { Mail } from "lucide-react";
import { apiBaseUrl, apiFetch } from "@/lib/api";

type StatusResponse = {
  googleConnection: { status: string; hasEncryptedSecrets: boolean };
};

/**
 * Owner-only, top-of-page prompt shown while this band has no connected Gmail.
 * Pitches cannot be drafted or sent from the band's mailbox until an owner connects it.
 */
export function ConnectGmailBanner({ artistId, artistName }: { artistId: string; artistName: string }) {
  const [connected, setConnected] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<StatusResponse>(`/integrations/status?artistId=${encodeURIComponent(artistId)}`, { cache: "no-store" })
      .then((res) => {
        if (!cancelled) setConnected(res.googleConnection.status === "active" && res.googleConnection.hasEncryptedSecrets);
      })
      .catch(() => {
        if (!cancelled) setConnected(null);
      });
    return () => {
      cancelled = true;
    };
  }, [artistId]);

  if (connected !== false) return null;

  const connectHref = `${apiBaseUrl()}/integrations/google/authorize?artistId=${encodeURIComponent(artistId)}`;
  return (
    <aside
      data-app-chrome
      data-testid="connect-gmail-banner"
      aria-label="Connect Gmail"
      className="mb-4 flex flex-col gap-3 rounded-lg border border-cyan-500/40 bg-[var(--surface-2)] px-4 py-3 text-sm text-[var(--text-primary)] sm:flex-row sm:items-center sm:justify-between"
    >
      <span className="inline-flex items-start gap-2">
        <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
        <span>
          <strong>Connect Gmail for {artistName}</strong>{" "}
          <span className="text-[var(--text-secondary)]">to send approved pitches from your mailbox. Nothing sends until you approve and execute it.</span>
        </span>
      </span>
      <a
        href={connectHref}
        className="inline-flex min-h-11 items-center justify-center rounded-md bg-[var(--accent)] px-4 font-semibold text-[var(--on-accent)]"
      >
        Connect Gmail
      </a>
    </aside>
  );
}
