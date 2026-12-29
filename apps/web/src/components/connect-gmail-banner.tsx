"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Mail } from "lucide-react";
import { apiBaseUrl, apiFetch } from "@/lib/api";
import { GMAIL_COMPOSE_SCOPE, gmailBannerState } from "@/lib/google-gmail-state";

type Connection = { status: string; hasEncryptedSecrets: boolean; scopes?: string[]; reconnectRequired?: boolean; readAccessNeeded?: boolean; accountLabel?: string | null };
type Personal = { status: string; accountLabel: string | null; useForSending: boolean };
export type GmailStatus = {
  googleConnection: Connection;
  personalGoogleConnection?: Personal | null;
  canMoveBandGoogleToPersonal?: boolean;
  googleOauthConfigured?: boolean;
  googleConnectBlocked?: "dev_login" | null;
};

// Screens where someone drafts, reads or sets up band email. Approvals shows its own copy when an email is waiting.
const GMAIL_PAGES = ["/booking", "/booking-agent", "/booking-campaigns", "/booking-inbox", "/booking-loop", "/network", "/notifications", "/settings", "/duder"];

/** Personal grants belong to the signed-in user. Band grants remain owner-managed. */
export function ConnectGmailBanner({ artistId, artistName, initialStatus, canConnectBand = true, emailWaiting = false, inShell = false }: {
  artistId: string; artistName: string; initialStatus?: GmailStatus | null; canConnectBand?: boolean; emailWaiting?: boolean; inShell?: boolean;
}) {
  const pathname = usePathname();
  const needsGmail = emailWaiting || GMAIL_PAGES.some((page) => pathname === page || pathname?.startsWith(`${page}/`));
  // Home stays quiet for a band that never set up Gmail, and warns when a sender it did set up needs attention.
  // Booking renders this banner below the current pitch.
  const offPage = (inShell && pathname === "/booking") || (!needsGmail && pathname !== "/dashboard");
  const [result, setResult] = useState<{ artistId: string; data: GmailStatus | null } | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // SSR may seed this band's status. A missing seed still loads on the client.
  const seeded = version === 0 && initialStatus ? initialStatus : undefined;
  const data = result?.artistId === artistId ? result.data : seeded;
  useEffect(() => {
    if (offPage) return;
    if (version === 0 && initialStatus) return;
    let cancelled = false;
    apiFetch<GmailStatus>(`/integrations/status?artistId=${encodeURIComponent(artistId)}`, { cache: "no-store" })
      .then((value) => { if (!cancelled) setResult({ artistId, data: value }); })
      .catch(() => { if (!cancelled) setResult({ artistId, data: null }); });
    return () => { cancelled = true; };
  }, [artistId, initialStatus, version, offPage]);

  async function change(method: "PATCH" | "DELETE", useForSending?: boolean) {
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/integrations/google/personal?artistId=${encodeURIComponent(artistId)}`, {
        method, ...(method === "PATCH" ? { json: { useForSending } } : {})
      });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t update your Gmail connection.");
    } finally { setBusy(false); }
  }
  async function moveBandConnection() {
    if (!window.confirm("Move this Gmail to your personal account? Band inbox reading, Calendar and Drive will need a new band connection.")) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/integrations/google/personal/move-band-connection?artistId=${encodeURIComponent(artistId)}`, { method: "PATCH", json: {} });
      setVersion((v) => v + 1);
    } catch (e) { setError(e instanceof Error ? e.message : "Couldn’t move the connection."); }
    finally { setBusy(false); }
  }
  if (offPage) return null;
  if (data === undefined) return null;
  if (data === null) return <p role="alert" className="mb-4 text-sm">BandDuder couldn’t check Gmail. Refresh to try again.</p>;

  const band = gmailBannerState(data.googleConnection);
  const bandNeedsCompose = data.googleConnection.scopes !== undefined &&
    !data.googleConnection.scopes.includes(GMAIL_COMPOSE_SCOPE);
  const personal = data.personalGoogleConnection;
  const personalSelected = personal?.useForSending === true;
  const configured = data.googleOauthConfigured !== false && !data.googleConnectBlocked;
  const base = `${apiBaseUrl()}/integrations/google/authorize?artistId=${encodeURIComponent(artistId)}`;
  // A selected personal grant takes precedence even when it needs reconnecting.
  const bandUnverified = band === "connected" && !data.googleConnection.accountLabel?.trim();
  const senderReady = personalSelected ? personal.status === "active" : band === "connected";
  const campaignVerificationNeeded = !personalSelected && bandUnverified;
  if (!needsGmail && !error && ((band === "absent" && !personal) || (senderReady && !campaignVerificationNeeded))) return null;
  const sender = personalSelected ? (personal.accountLabel ?? "Your Gmail") :
    band === "connected" ? (data.googleConnection.accountLabel ?? "Band Gmail") : null;
  const reconnectSender = personalSelected ? !senderReady : band === "reconnect";
  const senderGuidance = campaignVerificationNeeded && configured
      ? canConnectBand
        ? "Reconnect band Gmail to verify its mailbox before drafting or sending campaign pitches."
        : "Ask a band owner to reconnect band Gmail to verify its mailbox before drafting or sending campaign pitches."
    : personal?.status === "active" && !personalSelected
      ? "Choose Use my Gmail under Manage email accounts before approving a send."
    : !configured
      ? "Gmail connection is unavailable in this session. Check Google sign-in or server configuration."
      : reconnectSender
        ? "Reconnect the selected Gmail account before approving a send."
        : canConnectBand
          ? "Connect your Gmail or band Gmail before approving a send."
          : "Connect your Gmail or ask a band owner to connect band Gmail before approving a send.";
  const banner = (
    <aside data-app-chrome data-testid="connect-gmail-banner" className="mb-4 wrap-anywhere rounded-lg border border-cyan-500/30 bg-[var(--surface-2)] px-4 py-3 text-sm">
      <div className="flex items-center gap-2">
        <Mail className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
        <strong>Gmail for {artistName}</strong>
        <span className="text-[var(--text-secondary)]">
          · {campaignVerificationNeeded ? "Band Gmail · campaign verification needed" : senderReady ? `Sending as ${sender}` : reconnectSender ? "Sender needs reconnecting" : "No sender selected"}
        </span>
      </div>
      {(!senderReady || campaignVerificationNeeded) && <p className="mt-2">{senderGuidance}</p>}
      <details open={(!senderReady || campaignVerificationNeeded) && configured ? true : undefined} className="mt-2">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-[var(--text-secondary)]">Manage email accounts</summary>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {configured && <a className="sb-btn-secondary min-h-11" href={`${base}&purpose=personal`}>{personal ? "Reconnect my Gmail" : "Connect my Gmail"}</a>}
          {canConnectBand && data.canMoveBandGoogleToPersonal && <button disabled={busy} className="sb-btn-secondary min-h-11" onClick={() => void moveBandConnection()}>Move matching band Gmail to my account</button>}
          {personal && <>
            <span>Your Gmail · {personal.accountLabel ?? "Connected account"} · {personal.status}</span>
            {!personalSelected && personal.status === "active" && <button disabled={busy} className="sb-btn-secondary min-h-11" onClick={() => void change("PATCH", true)}>Use my Gmail</button>}
            {personalSelected && <button disabled={busy || band !== "connected"} className="sb-btn-secondary min-h-11" onClick={() => void change("PATCH", false)}>Use band Gmail</button>}
            <button disabled={busy} className="sb-btn-secondary min-h-11" onClick={() => {
              if (window.confirm("Remove your saved Gmail connection? Future sends will use the band Gmail if connected.")) void change("DELETE");
            }}>Disconnect my Gmail</button>
          </>}
          <span>Band Gmail · {bandUnverified ? "Mailbox unverified" : band === "connected" ? (data.googleConnection.accountLabel ?? "Connected") : band}</span>
          {canConnectBand && configured && <a className="sb-btn-secondary min-h-11" href={`${base}${!bandNeedsCompose && data.googleConnection.readAccessNeeded ? "&access=inbox_read" : ""}`}>{band === "connected" || band === "reconnect" ? "Reconnect band Gmail" : "Connect band Gmail"}</a>}
        </div>
        {!configured && <p className="mt-2 text-[var(--text-secondary)]">Google connections are unavailable in this session.</p>}
        <p className="mt-2 text-[var(--text-secondary)]">Your Gmail is private to you. Band Gmail is managed by a band owner. Inbox reading, Calendar and Drive remain band connections.</p>
      </details>
      {error && <p role="alert" className="mt-2">{error}</p>}
    </aside>
  );
  if (pathname === "/duder" && band === "absent" && !personal && !error && !busy) {
    return <details className="mb-2 text-sm" data-app-chrome>
      <summary className="min-h-11 cursor-pointer content-center text-[var(--text-secondary)]">Email · Optional</summary>
      {banner}
    </details>;
  }
  return banner;
}
