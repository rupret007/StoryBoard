"use client";

import { useState } from "react";
import {
  GROKBOT_RESULT_OUTCOMES,
  GROKBOT_RESULT_OUTCOME_LABELS,
  type GrokBotBriefing,
  type GrokBotResult,
  type GrokBotResultOutcome,
  type GrokBotSuggestion
} from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";

export type GrokBotHandoff = {
  id: string;
  kind: "call" | "negotiate" | "research" | "other";
  status: string;
  summary: string;
  deepLink: string;
  suggestedByApp: boolean;
  lastError: string | null;
  responseNote: string | null;
  briefing: GrokBotBriefing | null;
  approvedAt: string | null;
  result: GrokBotResult | null;
  createdAt: string;
};

export type GrokBotHandoffList = { configured: boolean; canRequest: boolean; canApprove: boolean; escalations: GrokBotHandoff[] };

const STATUS_TEXT: Record<string, string> = {
  awaiting_approval: "Waiting for an owner to approve",
  not_configured: "Approved. Hand the briefing to Grok Bot yourself",
  sent: "Approved and with Grok Bot",
  failed: "Approved, but Grok Bot could not be reached",
  in_progress: "Grok Bot is working on it",
  answered: "Answered",
  declined: "Grok Bot passed",
  cancelled: "Withdrawn"
};
const KIND_TEXT = { call: "Call", negotiate: "Negotiate", research: "Research", other: "Other" } as const;
const RESULT_OPEN = new Set(["not_configured", "sent", "failed", "in_progress"]);

function messageOf(cause: unknown) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : "That did not save. Try again.";
}

/**
 * Suggestions, briefings, owner approval and results for Grok Bot handoffs.
 * Approving is the only step that lets anything reach Grok Bot; any call or
 * message Grok Bot drafts still comes back here for approval.
 */
export function GrokBotHandoffs({ artistId, initial, suggestions }: { artistId: string; initial: GrokBotHandoffList; suggestions: GrokBotSuggestion[] }) {
  const [rows, setRows] = useState<GrokBotHandoff[]>(initial.escalations);
  const [prepared, setPrepared] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [resultFor, setResultFor] = useState("");
  const [outcome, setOutcome] = useState<GrokBotResultOutcome>("reached");
  const [summary, setSummary] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [followUp, setFollowUp] = useState(true);
  const api = scopedApiFetch(artistId);

  async function act(key: string, request: () => Promise<GrokBotHandoff>, done: string) {
    if (busy) return;
    setBusy(key);
    setError("");
    setMessage("");
    try {
      const row = await request();
      setRows((current) => [row, ...current.filter((item) => item.id !== row.id)]);
      setMessage(done);
      return row;
    } catch (cause) {
      setError(messageOf(cause));
      return null;
    } finally {
      setBusy("");
    }
  }

  const suggestionKey = (item: GrokBotSuggestion) => `${item.kind}:${item.venueId ?? item.opportunityId ?? ""}`;
  async function prepare(item: GrokBotSuggestion) {
    const key = suggestionKey(item);
    const row = await act(key, () => api<GrokBotHandoff>("/grokbot/escalations", { method: "POST", json: {
      kind: item.kind, summary: item.summary, suggestedByApp: true,
      ...(item.venueId ? { venueId: item.venueId } : {}), ...(item.opportunityId ? { opportunityId: item.opportunityId } : {})
    } }), "Handoff saved for an owner to approve. Nothing was sent.");
    if (row) setPrepared((current) => ({ ...current, [key]: true }));
  }

  async function saveResult(id: string) {
    const text = summary.trim();
    if (!text) { setError("Add a short summary of what Grok Bot found."); return; }
    const step = nextStep.trim();
    const row = await act(`result:${id}`, () => api<GrokBotHandoff>(`/grokbot/escalations/${encodeURIComponent(id)}/result`, { method: "POST", json: {
      outcome, summary: text, nextSteps: step ? [step] : [], ...(step && followUp ? { followUpTask: true } : {})
    } }), step && followUp ? "Result saved and the next step added to Tasks. Nothing was sent." : "Result saved. Nothing was sent.");
    if (row) { setResultFor(""); setSummary(""); setNextStep(""); }
  }

  const openSuggestions = suggestions.filter((item) => !prepared[suggestionKey(item)]);

  return (
    <div className="space-y-6">
      {!initial.configured ? <p className="text-sm text-[var(--text-secondary)]">This server has no Grok Bot connection, so an approved handoff stays here for you to hand over with its briefing.</p> : null}

      <section className="sb-card space-y-3 p-4" aria-label="Suggested for Grok Bot">
        <h2 className="text-lg font-semibold">Suggested for Grok Bot</h2>
        {openSuggestions.length ? (
          <ul className="space-y-2">
            {openSuggestions.map((item) => (
              <li key={suggestionKey(item)} className="space-y-1 rounded-lg border border-white/10 p-3">
                <p className="text-sm font-medium">{KIND_TEXT[item.kind]}: {item.summary}</p>
                <p className="text-xs text-slate-300">{item.reason}</p>
                {initial.canRequest ? (
                  <button type="button" className="sb-btn-secondary min-h-11" disabled={Boolean(busy)} onClick={() => void prepare(item)}>
                    {busy === suggestionKey(item) ? "Saving…" : "Prepare a handoff"}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-300">Nothing to suggest right now.</p>}
      </section>

      <section className="sb-card space-y-3 p-4" aria-label="Handoffs">
        <h2 className="text-lg font-semibold">Handoffs</h2>
        {rows.length ? (
          <ul className="space-y-3">
            {rows.map((row) => (
              <li key={row.id} className="space-y-2 rounded-lg border border-white/10 p-3">
                <p className="text-sm font-medium">{KIND_TEXT[row.kind]}: {row.summary}</p>
                <p className="text-xs text-slate-300">{STATUS_TEXT[row.status] ?? row.status}{row.suggestedByApp ? " · suggested by StoryBoard" : ""}</p>
                {row.briefing ? (
                  <details className="text-xs">
                    <summary>Briefing for Grok Bot</summary>
                    <pre className="mt-2 whitespace-pre-wrap rounded border border-white/10 p-2">{row.briefing.text}</pre>
                  </details>
                ) : null}
                {row.result ? (
                  <div className="space-y-1 text-xs">
                    <p className="font-medium">{GROKBOT_RESULT_OUTCOME_LABELS[row.result.outcome]}: {row.result.summary}</p>
                    {row.result.facts.map((fact) => <p key={`${fact.label}:${fact.value}`}>{fact.label}: {fact.value}</p>)}
                    {row.result.nextSteps.map((step) => <p key={step}>Next: {step}</p>)}
                  </div>
                ) : row.responseNote ? <p className="whitespace-pre-wrap text-xs">{row.responseNote}</p> : null}
                <div className="flex flex-wrap gap-2">
                  {row.status === "awaiting_approval" && initial.canApprove ? (
                    <button type="button" className="sb-btn-primary min-h-11" disabled={Boolean(busy)}
                      onClick={() => void act(`approve:${row.id}`, () => api<GrokBotHandoff>(`/grokbot/escalations/${encodeURIComponent(row.id)}/approve`, { method: "POST" }),
                        initial.configured ? "Approved and handed to Grok Bot. Anything it drafts comes back for approval." : "Approved. Hand the briefing to Grok Bot yourself; nothing was sent.")}>
                      Approve handoff
                    </button>
                  ) : null}
                  {row.status === "awaiting_approval" && initial.canRequest ? (
                    <button type="button" className="sb-btn-secondary min-h-11" disabled={Boolean(busy)}
                      onClick={() => void act(`cancel:${row.id}`, () => api<GrokBotHandoff>(`/grokbot/escalations/${encodeURIComponent(row.id)}/cancel`, { method: "POST" }), "Withdrawn. Nothing was sent.")}>
                      {initial.canApprove ? "Decline" : "Withdraw"}
                    </button>
                  ) : null}
                  {RESULT_OPEN.has(row.status) && row.approvedAt && !row.result && initial.canRequest && resultFor !== row.id ? (
                    <button type="button" className="sb-btn-secondary min-h-11" disabled={Boolean(busy)} onClick={() => { setResultFor(row.id); setError(""); }}>Record the result</button>
                  ) : null}
                </div>
                {resultFor === row.id ? (
                  <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void saveResult(row.id); }}>
                    <label className="text-xs">Outcome
                      <select className="sb-input mt-1 block min-h-11 w-full" value={outcome} onChange={(event) => setOutcome(event.target.value as GrokBotResultOutcome)}>
                        {GROKBOT_RESULT_OUTCOMES.map((value) => <option key={value} value={value}>{GROKBOT_RESULT_OUTCOME_LABELS[value]}</option>)}
                      </select>
                    </label>
                    <label className="text-xs">What Grok Bot found
                      <textarea name="summary" className="sb-input mt-1 block min-h-24 w-full" maxLength={2000} value={summary} onChange={(event) => setSummary(event.target.value)} />
                    </label>
                    <label className="text-xs">Next step (optional)
                      <input name="nextStep" className="sb-input mt-1 block min-h-11 w-full" maxLength={300} value={nextStep} onChange={(event) => setNextStep(event.target.value)} />
                    </label>
                    <label className="text-xs"><input type="checkbox" checked={followUp} onChange={(event) => setFollowUp(event.target.checked)} /> Add the next step to Tasks</label>
                    <div className="flex gap-2">
                      <button type="submit" className="sb-btn-primary min-h-11" disabled={Boolean(busy)}>Save result</button>
                      <button type="button" className="sb-btn-secondary min-h-11" onClick={() => setResultFor("")}>Cancel</button>
                    </div>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-slate-300">No handoffs yet.</p>}
      </section>
      {message ? <p role="status" className="text-sm text-emerald-200">{message}</p> : null}
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
    </div>
  );
}
