"use client";

import {
  SOCIAL_VOICE_KEYS,
  socialConnectionLine,
  socialConnectedMessage,
  socialConnectErrorMessage,
  voiceProfileFor,
  type SocialVoiceKey
} from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { SocialWorkspace } from "./social-client";

type VoiceDraft = {
  voiceKey: SocialVoiceKey;
  toneDescription: string;
  toneRules: string;
  bannedPhrases: string;
  bannedTopics: string;
  emojiTolerance: number;
  confirmedFacts: string;
};

type PageChoice = { id: string; name: string; instagramUsername: string | null };

function lines(value: string): string[] {
  return value.split("\n").map((line) => line.trim()).filter(Boolean);
}

export function SocialConnections({
  artistId,
  isOwner,
  initial,
  onRefresh,
  connected,
  connectError,
  pagePicker
}: {
  artistId: string | null;
  isOwner: boolean;
  initial: SocialWorkspace | null;
  onRefresh: (workspace: SocialWorkspace) => void;
  connected?: string | undefined;
  connectError?: string | undefined;
  pagePicker?: string | undefined;
}) {
  const apiFetch = scopedApiFetch(artistId);
  const [workspace, setWorkspace] = useState(initial);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pages, setPages] = useState<PageChoice[]>([]);
  const [blogId, setBlogId] = useState(initial?.metricool?.blogId ?? "");
  const [confirmDisconnect, setConfirmDisconnect] = useState<string | null>(null);
  const voice = initial?.voice;
  const [draft, setDraft] = useState<VoiceDraft>({
    voiceKey: (voice?.voiceKey ?? "unknown") as SocialVoiceKey,
    toneDescription: voice?.toneDescription ?? "",
    toneRules: (voice?.toneRules ?? []).join("\n"),
    bannedPhrases: (voice?.bannedPhrases ?? []).join("\n"),
    bannedTopics: (voice?.bannedTopics ?? []).join("\n"),
    emojiTolerance: voice?.emojiTolerance ?? 0,
    confirmedFacts: (voice?.confirmedFacts ?? []).join("\n")
  });
  const connectedMessage = socialConnectedMessage(connected);
  const errorMessage = socialConnectErrorMessage(connectError);

  useEffect(() => {
    if (!pagePicker || !isOwner) return;
    let active = true;
    scopedApiFetch(artistId)<{ pages: PageChoice[] }>(`/social/meta/pages/${encodeURIComponent(pagePicker)}`)
      .then((result) => { if (active) setPages(result.pages); })
      .catch((failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : "The Facebook Page list could not be loaded.");
      });
    return () => { active = false; };
  }, [artistId, isOwner, pagePicker]);

  async function refresh() {
    const next = await apiFetch<SocialWorkspace>("/social");
    setWorkspace(next);
    onRefresh(next);
    setBlogId(next.metricool?.blogId ?? "");
  }

  async function run(label: string, task: () => Promise<string | void>) {
    setError("");
    setMessage("");
    try {
      const detail = await task();
      setMessage(detail || label);
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That did not save.");
    }
  }

  return (
    <div className="space-y-4">
      {connectedMessage ? <p className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-3 text-sm text-[var(--text-primary)]" role="status" data-testid="social-connected-banner">{connectedMessage}</p> : null}
      {errorMessage ? <p className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-3 text-sm text-[var(--danger)]" role="alert" data-testid="social-connect-error-banner">{errorMessage}</p> : null}
      {message ? <p className="text-sm text-[var(--text-primary)]" role="status">{message}</p> : null}
      {error ? <p className="text-sm text-[var(--danger)]" role="alert">{error}</p> : null}

      {pages.length > 0 ? (
        <SurfaceCard className="space-y-3">
          <h2 className="text-lg font-semibold">Choose a Facebook Page</h2>
          <p className="text-sm text-[var(--text-secondary)]">This login manages more than one Page. Pick the Page for this band. Its linked Instagram account is saved with it.</p>
          <ul className="space-y-2">
            {pages.map((page) => (
              <li key={page.id}>
                <button
                  type="button"
                  className="sb-btn-secondary min-h-11 w-full justify-start px-3 text-left"
                  disabled={!isOwner}
                  onClick={() => void run(`${page.name} is connected for this band.`, async () => {
                    await apiFetch(`/social/meta/pages/${encodeURIComponent(pagePicker ?? "")}`, { method: "POST", json: { pageId: page.id } });
                    setPages([]);
                  })}
                >
                  {page.name}{page.instagramUsername ? ` · Instagram @${page.instagramUsername}` : ""}
                </button>
              </li>
            ))}
          </ul>
        </SurfaceCard>
      ) : null}

      <SurfaceCard className="space-y-3" data-testid="social-saved-connections">
        <h2 className="text-lg font-semibold">Saved logins</h2>
        {(workspace?.connections ?? []).length === 0 ? (
          <p className="text-sm text-[var(--text-secondary)]">No Facebook, Instagram, YouTube, or TikTok login is saved for this band.</p>
        ) : (
          <ul className="space-y-3">
            {(workspace?.connections ?? []).map((row) => {
              const line = socialConnectionLine(row);
              return (
                <li key={row.provider} className="space-y-2 rounded-lg border border-[var(--border)] p-3">
                  <p className="text-sm font-medium text-[var(--text-primary)]">{line.title}</p>
                  <p className="text-sm text-[var(--text-secondary)]">{line.health}</p>
                  {isOwner && confirmDisconnect !== row.provider ? (
                    <button type="button" className="sb-btn-secondary min-h-11 px-3" data-testid={`social-disconnect-${row.provider}`} onClick={() => setConfirmDisconnect(row.provider)}>
                      Disconnect
                    </button>
                  ) : null}
                  {isOwner && confirmDisconnect === row.provider ? (
                    <div className="space-y-2">
                      <p className="text-sm text-[var(--text-primary)]">BandDuder asks the network to remove its access, then deletes the saved login for this band. Posts already made stay up.</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className="sb-btn-primary min-h-11 px-3" data-testid={`social-disconnect-confirm-${row.provider}`} onClick={() => void run("Disconnected.", async () => {
                          const result = await apiFetch<{ message: string }>(`/integrations/connections/${encodeURIComponent(row.provider)}`, { method: "DELETE" });
                          setConfirmDisconnect(null);
                          return result.message;
                        })}>
                          Disconnect for this band
                        </button>
                        <button type="button" className="sb-btn-secondary min-h-11 px-3" onClick={() => setConfirmDisconnect(null)}>Keep it</button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </SurfaceCard>

      <SurfaceCard className="space-y-3">
        <h2 className="text-lg font-semibold">Publishing mode</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          {workspace?.demoLocked
            ? "Demo Band stays simulated, even when the server is set to live publishing."
            : `This band is ${workspace?.bandAdapterMode === "real" ? "opted into live publishing" : "simulated"}. A live post still needs the server flag, an owner approval, and a connected account.`}
        </p>
        {isOwner && !workspace?.demoLocked ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="sb-btn-secondary min-h-11 px-3" onClick={() => void run("Publishing stays simulated.", () => apiFetch("/social/adapter-mode", { method: "PUT", json: { mode: "mock" } }).then(() => undefined))}>Keep simulated</button>
            <button type="button" className="sb-btn-primary min-h-11 px-3" onClick={() => void run("Live publishing is saved for this band. Nothing was posted.", () => apiFetch("/social/adapter-mode", { method: "PUT", json: { mode: "real" } }).then(() => undefined))}>Opt into live publishing</button>
          </div>
        ) : null}
        {isOwner ? (
          <button type="button" className="sb-btn-secondary min-h-11 px-3" data-testid="social-demo-accounts" onClick={() => void run("Demo accounts are ready for Facebook, Instagram, and YouTube.", () => apiFetch("/social/demo-accounts", { method: "POST", json: {} }).then(() => undefined))}>
            Set up demo accounts
          </button>
        ) : null}
        {isOwner ? (
          <button type="button" className="sb-btn-secondary min-h-11 px-3" data-testid="social-check-connection" onClick={() => void run("Connection check finished. Nothing was posted.", async () => {
            const result = await apiFetch<{ checks: Array<{ detail: string }> }>("/social/connections/check", { method: "POST", json: {} });
            return result.checks.map((row) => row.detail).join(" ");
          })}>
            Check connection
          </button>
        ) : null}
      </SurfaceCard>

      <SurfaceCard className="space-y-3">
        <h2 className="text-lg font-semibold">Band voice</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          {voice?.source === "saved" ? "This voice is saved for the band." : "This preview is seeded from the band name. Save it to keep your edits."}
        </p>
        <label className="block">
          <span className="sb-label">Voice</span>
          <select className="sb-select mt-1 min-h-11" value={draft.voiceKey} disabled={!isOwner} onChange={(event) => setDraft({ ...draft, voiceKey: event.target.value as SocialVoiceKey })}>
            {SOCIAL_VOICE_KEYS.map((key) => (
              <option key={key} value={key}>{voiceProfileFor(key)?.displayName ?? "Neutral"}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="sb-label">Tone</span>
          <textarea className="sb-input mt-1 min-h-24" value={draft.toneDescription} disabled={!isOwner} onChange={(event) => setDraft({ ...draft, toneDescription: event.target.value })} />
        </label>
        <label className="block">
          <span className="sb-label">Tone rules, one per line</span>
          <textarea className="sb-input mt-1 min-h-24" value={draft.toneRules} disabled={!isOwner} onChange={(event) => setDraft({ ...draft, toneRules: event.target.value })} />
        </label>
        <label className="block">
          <span className="sb-label">Banned phrases, one per line</span>
          <textarea className="sb-input mt-1 min-h-24" value={draft.bannedPhrases} disabled={!isOwner} onChange={(event) => setDraft({ ...draft, bannedPhrases: event.target.value })} />
        </label>
        {isOwner ? (
          <button
            type="button"
            className="sb-btn-primary min-h-11 px-3"
            data-testid="social-save-voice"
            onClick={() => void run("Band voice saved.", () => apiFetch("/social/voice", {
              method: "PUT",
              json: {
                ...draft,
                toneRules: lines(draft.toneRules),
                bannedPhrases: lines(draft.bannedPhrases),
                bannedTopics: lines(draft.bannedTopics),
                confirmedFacts: lines(draft.confirmedFacts)
              }
            }).then(() => undefined))}
          >
            Save voice
          </button>
        ) : <p className="text-sm text-[var(--text-secondary)]">Only an owner can save this voice.</p>}
      </SurfaceCard>

      <SurfaceCard className="space-y-3">
        <h2 className="text-lg font-semibold">Metricool</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          {workspace?.metricool
            ? `Blog ${workspace.metricool.blogId} is saved. Verified ${workspace.metricool.verifiedAt} by ${workspace.metricool.verifiedBy}. BandDuder does not call Metricool from this form.`
            : "No Metricool blog is saved for this band. Paste the numeric blog id from Metricool."}
        </p>
        {isOwner ? (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void run(blogId.trim() ? "Metricool blog saved." : "Metricool blog cleared.", () => apiFetch("/social/metricool", { method: "PUT", json: { blogId } }).then(() => undefined)); }}>
            <label className="block min-w-0 flex-1">
              <span className="sb-label">Blog id</span>
              <input className="sb-input mt-1 min-h-11" inputMode="numeric" value={blogId} onChange={(event) => setBlogId(event.target.value)} data-testid="social-metricool-blog" />
            </label>
            <button type="submit" className="sb-btn-primary min-h-11 px-3" data-testid="social-metricool-save">Save blog id</button>
          </form>
        ) : null}
      </SurfaceCard>
    </div>
  );
}
