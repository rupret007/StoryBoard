"use client";

import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

export type ReplyVoiceView = {
  settings: { signerOperatorId: string; signerName: string; signOff: string; tone: "casual" | "plain"; updatedAt: string } | null;
  active: boolean;
  members: { operatorId: string; name: string | null }[];
};

type VoiceFlag = { code: string; message: string; excerpt: string };

const SIGN_OFFS = [["vary", "Mix it up"], ["Thanks", "Thanks"], ["Thanks!", "Thanks!"], ["Cheers", "Cheers"], ["Talk soon", "Talk soon"], ["Appreciate it", "Appreciate it"]] as const;

function reasonOf(cause: unknown, fallback: string) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;
}

/** Who signs booking replies. First pitches keep their template; replies come from one band member, in their own name. */
export function ReplyVoiceCard({ artistId, canManage, isOwner, voice, loadError }: {
  artistId: string | null; canManage: boolean; isOwner: boolean; voice: ReplyVoiceView | null; loadError: boolean;
}) {
  const router = useRouter();
  const named = voice?.members.filter((member) => member.name) ?? [];
  const [signer, setSigner] = useState(voice?.settings?.signerOperatorId ?? named[0]?.operatorId ?? "");
  const [name, setName] = useState(voice?.settings?.signerName ?? named[0]?.name?.split(/\s+/)[0] ?? "");
  const [signOff, setSignOff] = useState(voice?.settings?.signOff ?? "vary");
  const [tone, setTone] = useState<"casual" | "plain">(voice?.settings?.tone ?? "casual");
  const [draft, setDraft] = useState("");
  const [flags, setFlags] = useState<VoiceFlag[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await scopedApiFetch(artistId)("/reply-voice", { method: "PUT", json: { signerOperatorId: signer, signerName: name.trim(), signOff, tone } });
      setMessage(`Replies will be signed ${name.trim()}. Each one still waits in Approvals.`);
      router.refresh();
    } catch (cause) {
      setError(reasonOf(cause, "Reply voice could not be saved. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setBusy(true);
    setError(null);
    try {
      const result = await scopedApiFetch(artistId)("/reply-voice/check", { method: "POST", json: { body: draft } }) as { flags: VoiceFlag[] };
      setFlags(result.flags);
    } catch (cause) {
      setError(reasonOf(cause, "The reply could not be checked. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const signerName = voice?.settings && voice.active ? voice.settings.signerName : null;
  return (
    <SurfaceCard>
      <section aria-labelledby="reply-voice-heading" id="reply-voice" data-testid="reply-voice">
        <h2 id="reply-voice-heading" className="text-lg font-semibold">Reply voice</h2>
        {loadError || !voice ? (
          <p role="alert" className="mt-3 text-sm text-amber-100">Reply voice could not be loaded. Refresh to try again.</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              {signerName
                ? `Answers to venues are written short and plain and signed ${signerName}. First pitches keep their own template.`
                : voice.settings
                  ? "The member picked to sign replies is no longer in the band, so answers are signed by the band. Pick someone new."
                  : "Answers to venues are signed by the band until you pick a member to sign them."}
            </p>
            {isOwner ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-sm">Who signs
                  <select className="sb-input mt-1 w-full" value={signer} onChange={(event) => { setSigner(event.target.value); setName(named.find((member) => member.operatorId === event.target.value)?.name?.split(/\s+/)[0] ?? ""); }}>
                    {named.map((member) => <option key={member.operatorId} value={member.operatorId}>{member.name}</option>)}
                  </select>
                </label>
                <label className="text-sm">Name they sign with
                  <input className="sb-input mt-1 w-full" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
                </label>
                <label className="text-sm">Sign-off
                  <select className="sb-input mt-1 w-full" value={signOff} onChange={(event) => setSignOff(event.target.value)}>
                    {SIGN_OFFS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label className="text-sm">Tone
                  <select className="sb-input mt-1 w-full" value={tone} onChange={(event) => setTone(event.target.value === "plain" ? "plain" : "casual")}>
                    <option value="casual">Casual</option>
                    <option value="plain">Plain</option>
                  </select>
                </label>
                <p className="text-sm text-[var(--text-secondary)] sm:col-span-2">Only a member can sign, and only with their own first or full name.</p>
                <div className="sm:col-span-2">
                  <button type="button" className="sb-btn-primary min-h-11" disabled={busy || !signer || !name.trim()} onClick={() => void save()}>Save reply voice</button>
                </div>
              </div>
            ) : null}
            {canManage ? (<>
            <label className="mt-4 block text-sm">Check a reply before it goes to Approvals
              <textarea className="sb-input mt-1 min-h-24 w-full" value={draft} maxLength={20000} onChange={(event) => { setDraft(event.target.value); setFlags(null); }} />
            </label>
            <button type="button" className="sb-btn-secondary mt-2 min-h-11" disabled={busy || !draft.trim()} onClick={() => void check()}>Check the wording</button>
            {flags ? (
              flags.length === 0
                ? <p role="status" className="mt-2 text-sm">Reads like a person wrote it.</p>
                : <ul className="mt-2 space-y-1 text-sm" aria-label="Wording to fix">{flags.map((flag) => <li key={flag.code}>{flag.message} “{flag.excerpt}”</li>)}</ul>
            ) : null}
            </>) : null}
          </>
        )}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message}</p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
