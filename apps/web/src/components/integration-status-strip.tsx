"use client";

import { useEffect, useState } from "react";
import { Link2, Loader2 } from "lucide-react";
import { apiBaseUrl, apiFetch } from "@/lib/api";
import { GMAIL_COMPOSE_SCOPE, gmailBannerState } from "@/lib/google-gmail-state";

type StatusResponse = {
  providers: Record<string, string>;
  googleConnection: {
    status: string;
    hasEncryptedSecrets: boolean;
    scopes?: string[];
    reconnectRequired?: boolean;
    readAccessNeeded?: boolean;
  };
  googleOauthConfigured?: boolean;
  googleConnectBlocked?: "dev_login" | null;
};

function providerStatus(mode: string | undefined) {
  if (mode === "real") return "available";
  if (mode === "mock") return "test mode";
  return "unavailable";
}

export function IntegrationStatusStrip({ artistId, canConnectGoogle }: { artistId: string; canConnectGoogle: boolean }) {
  const [result, setResult] = useState<{ artistId: string; data: StatusResponse | null } | null>(null);
  const data = result?.artistId === artistId ? result.data : undefined;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch<StatusResponse>(
          `/integrations/status?artistId=${encodeURIComponent(artistId)}`,
          { cache: "no-store" }
        );
        if (!cancelled) {
          setResult({ artistId, data: res });
        }
      } catch {
        if (!cancelled) {
          setResult({ artistId, data: null });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [artistId]);


  if (data === null) {
    return (
      <p role="status" className="text-[11px] text-[var(--text-muted)]">
        StoryBoard couldn’t check connected services. Refresh this page to check again.
      </p>
    );
  }

  if (!data) {
    return (
      <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
        <Loader2 className="h-3 w-3 animate-spin" />
        Loading integrations…
      </div>
    );
  }

  const gc = data.googleConnection;
  const gmail = gmailBannerState(gc);
  const composeNeeded = gc.scopes !== undefined && !gc.scopes.includes(GMAIL_COMPOSE_SCOPE);
  const gConnected = gc.status === "active" && gc.hasEncryptedSecrets;
  const reconnect = gmail === "reconnect" || Boolean(gc.readAccessNeeded);
  const actionNeeded = !gConnected || reconnect;
  const oauthOff = data.googleOauthConfigured === false;
  const devLogin = data.googleConnectBlocked === "dev_login";
  const connectHref = `${apiBaseUrl()}/integrations/google/authorize?artistId=${encodeURIComponent(artistId)}${gc.readAccessNeeded && !composeNeeded ? "&access=inbox_read" : ""}`;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-lg)] border border-cyan-500/15 bg-[var(--surface-1)]/80 px-3 py-2 text-[11px] text-[var(--text-secondary)]">
      <span className="inline-flex items-center gap-1 font-medium text-[var(--text-primary)]">
        <Link2 className="h-3 w-3 text-[var(--accent)]" />
        Integrations
      </span>
      <span className="text-[var(--text-muted)]">
        Gmail {providerStatus(data.providers["gmail"])} · Calendar {providerStatus(data.providers["calendar"])} · Drive {providerStatus(data.providers["drive"])}
      </span>
      <span className="text-[var(--text-muted)]">
        {(gc.status === "reconnect_required" || (gmail === "reconnect" && !composeNeeded && !gc.readAccessNeeded)) ? "Google connection expired" : gConnected ? "Google account connected" : "Google account needed"}
      </span>
      {composeNeeded && gConnected ? <span>Band Gmail permission needed</span> : gc.readAccessNeeded && gConnected ? <span>Gmail inbox permission needed</span> : null}
      {actionNeeded && canConnectGoogle && (oauthOff || devLogin) ? (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-semibold text-amber-200">Preview</span>
          <button type="button" disabled className="inline-flex min-h-11 items-center rounded-md border border-cyan-500/30 px-3 font-medium text-cyan-200 opacity-60">
            {reconnect ? "Reconnect Gmail" : "Connect Gmail"}
          </button>
          <span>{devLogin ? "Dev login is a shared preview, so it can’t connect Gmail. Sign in with Google to connect it." : "Credentials are not configured on this server yet."}</span>
        </span>
      ) : null}
      {actionNeeded && canConnectGoogle && !oauthOff && !devLogin ? (
        <a
          href={connectHref}
          className="inline-flex min-h-11 items-center rounded-md border border-cyan-500/30 px-3 font-medium text-cyan-200 transition hover:border-cyan-400/50 hover:text-cyan-100"
        >
          {reconnect ? "Reconnect Gmail" : "Connect Gmail"}
        </a>
      ) : null}
      {actionNeeded && !canConnectGoogle ? (
        <span>{reconnect ? "Ask a band owner to reconnect Gmail." : "Ask a band owner to connect Gmail."}</span>
      ) : null}
    </div>
  );
}
