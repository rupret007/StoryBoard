"use client";

import { Bot, Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { apiFetch } from "@/lib/api";

/** Matches the API: below this analysis confidence the app suggests Grok Bot. */
export const GROKBOT_LOW_CONFIDENCE = 0.6;

export type GrokBotKind = "call" | "negotiate" | "research" | "reply_chase" | "other";
const PLAN_KINDS = new Set<GrokBotKind>(["call", "negotiate", "reply_chase"]);

const KIND_LABELS: Record<GrokBotKind, string> = {
  call: "Call the venue",
  negotiate: "Help negotiate",
  research: "Research",
  reply_chase: "Chase a reply",
  other: "Something else"
};

type EscalationResult = { id: string; status: string; lastError: string | null };

/**
 * Sends one escalation to Grok Bot (signed webhook). Grok Bot's answer comes back as a note
 * or a pending approval; nothing is sent to a venue from here.
 */
export function AskGrokBot({
  artistId,
  defaultKind = "research",
  defaultSummary = "",
  venueId,
  opportunityId,
  replyId,
  suggested = false,
  disabled = false
}: {
  artistId: string | null;
  defaultKind?: GrokBotKind;
  defaultSummary?: string;
  venueId?: string | null;
  opportunityId?: string | null;
  replyId?: string | null;
  /** True when the app suggests it (for example low analysis confidence). */
  suggested?: boolean;
  disabled?: boolean;
}) {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<GrokBotKind>(defaultKind);
  const [summary, setSummary] = useState(defaultSummary);
  const [dates, setDates] = useState(["", "", ""]);
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<EscalationResult>("/grokbot/escalations", {
        method: "POST",
        ...(artistId ? { artistId } : {}),
        json: {
          kind,
          summary,
          ...(venueId ? { venueId } : {}),
          ...(opportunityId ? { opportunityId } : {}),
          ...(replyId ? { replyId } : {}),
          ...(suggested ? { suggestedByApp: true } : {}),
          ...(PLAN_KINDS.has(kind) && dates.some(Boolean) ? { targetDates: dates.filter(Boolean) } : {}),
          ...(PLAN_KINDS.has(kind) && ask.trim() ? { ask: ask.trim() } : {})
        }
      });
      setResult(
        res.status === "awaiting_approval"
          ? "Saved for an owner to approve. Nothing goes to Grok Bot until then; see Grok Bot handoffs."
          : res.status === "sent"
          ? "Sent to Grok Bot. Its answer will show up here as a note or an approval."
          : res.status === "not_configured"
            ? "Saved, but the Grok Bot webhook isn't set up on this server yet."
            : `Couldn't reach Grok Bot (${res.lastError ?? "unknown error"}). It's saved in the activity log.`
      );
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3" data-testid="ask-grok-bot">
      {suggested && !open && !result ? (
        <p className="mb-2 text-xs text-amber-300">Low confidence on this one. Grok Bot can take a closer look.</p>
      ) : null}
      {!open ? (
        <button
          type="button"
          className="sb-btn-secondary min-h-11"
          disabled={disabled || busy}
          onClick={() => { setOpen(true); setResult(null); }}
        >
          <Bot className="h-4 w-4" aria-hidden="true" />
          Ask Grok Bot
        </button>
      ) : (
        <div className="grid gap-2 rounded-lg border border-[var(--border)] p-3">
          <label className="text-xs font-medium text-[var(--text-secondary)]" htmlFor={`${formId}-kind`}>What should Grok Bot do?</label>
          <select id={`${formId}-kind`} className="sb-input min-h-11" value={kind} onChange={(e) => setKind(e.target.value as GrokBotKind)}>
            {(Object.keys(KIND_LABELS) as GrokBotKind[]).map((k) => (
              <option key={k} value={k}>{KIND_LABELS[k]}</option>
            ))}
          </select>
          <label className="text-xs font-medium text-[var(--text-secondary)]" htmlFor={`${formId}-summary`}>Short context</label>
          <textarea
            id={`${formId}-summary`}
            className="sb-input min-h-24"
            maxLength={2000}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
          {PLAN_KINDS.has(kind) ? (
            <fieldset className="grid gap-2">
              <legend className="text-xs font-medium text-[var(--text-secondary)]">Dates to ask about (optional)</legend>
              <div className="flex flex-wrap gap-2">
                {dates.map((value, index) => (
                  <input key={`date-${index}`} type="date" aria-label={`Date ${index + 1}`} className="sb-input min-h-11" value={value}
                    onChange={(e) => setDates((current) => current.map((day, i) => (i === index ? e.target.value : day)))} />
                ))}
              </div>
              <label className="text-xs font-medium text-[var(--text-secondary)]" htmlFor={`${formId}-ask`}>The ask (optional)</label>
              <input id={`${formId}-ask`} className="sb-input min-h-11" maxLength={300} value={ask} onChange={(e) => setAsk(e.target.value)} />
              <p className="text-xs text-[var(--text-muted)]">Grok Bot speaks as the band&apos;s booking manager and says it is an AI if asked. The fee floor comes from your booking rules.</p>
            </fieldset>
          ) : null}
          <p className="text-xs text-[var(--text-muted)]">An owner approves the handoff first. Grok Bot answers with a note or a draft for you to approve. It never sends anything on its own.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="sb-btn-primary min-h-11" disabled={busy || !summary.trim()} onClick={() => void submit()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              Send to Grok Bot
            </button>
            <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
      {result ? <p role="status" className="mt-2 text-xs text-[var(--text-secondary)]">{result} <a href="/grok-bot" className="underline">Open Grok Bot handoffs</a></p> : null}
      {error ? <p role="alert" className="mt-2 text-xs text-red-300">{error}</p> : null}
    </div>
  );
}
