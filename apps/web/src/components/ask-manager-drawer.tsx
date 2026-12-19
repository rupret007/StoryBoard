"use client";

import {
  ASK_MANAGER_STARTERS,
  DUDER_LABELS,
  grokHandoffSummary,
  presentCommandResult,
  type AskStoryBoardProposal,
  type ManagerAssistantProposal,
  type ManagerAssistantRecord,
  type ManagerAssistantResponse
} from "@storyboard/shared";
import { Bot, Loader2, Send, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { DuderAvatar } from "@/components/brand/DuderAvatar";
import { scopedApiFetch } from "@/lib/api";
import { OPEN_ASK_MANAGER_EVENT } from "@/components/mobile/command-palette-items";

type Turn = {
  id: string;
  role: "user" | "manager";
  text: string;
  records?: ManagerAssistantRecord[];
  proposals?: ManagerAssistantProposal[];
  suggestGrokBot?: boolean;
  grokKind?: "research" | "other";
  conversationId?: string | null;
};

type Escalation = { id: string; status: string };

function canAsk(role: string) {
  return role === "owner" || role === "member";
}

export function AskManagerDrawer({
  artistId,
  membershipRole
}: {
  artistId: string | null;
  membershipRole: string;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<string | null>(null);
  const asking = canAsk(membershipRole);
  const owner = membershipRole === "owner";

  useEffect(() => {
    const openDrawer = () => {
      dialogRef.current?.showModal();
      setOpen(true);
    };
    window.addEventListener(OPEN_ASK_MANAGER_EVENT, openDrawer);
    return () => window.removeEventListener(OPEN_ASK_MANAGER_EVENT, openDrawer);
  }, []);

  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy || !asking || !artistId) return;
    const conversationId = [...turns].reverse().find((turn) => turn.conversationId)?.conversationId ?? null;
    setBusy(true);
    setError(null);
    setHandoff(null);
    setTurns((current) => [...current, { id: `user-${current.length}`, role: "user", text: message }]);
    try {
      const api = scopedApiFetch(artistId);
      const reply = await api<ManagerAssistantResponse>("/manager/assistant", {
        method: "POST",
        json: { message, ...(conversationId ? { conversationId } : {}) },
        signal: AbortSignal.timeout(25_000)
      });
      if (text === draft) setDraft("");
      setTurns((current) => [...current, {
        id: `manager-${current.length}`,
        role: "manager",
        text: reply.answer,
        records: reply.records,
        proposals: reply.proposals,
        suggestGrokBot: reply.suggestGrokBot,
        grokKind: reply.grokKind,
        conversationId: reply.conversationId
      }]);
    } catch (failure) {
      setTurns((current) => current.slice(0, -1));
      setError(failure instanceof Error ? failure.message : "The manager could not answer.");
    } finally {
      setBusy(false);
    }
  }

  async function confirm(proposal: ManagerAssistantProposal, turnId: string) {
    if (!artistId || busy || !asking) return;
    setBusy(true);
    setError(null);
    try {
      const api = scopedApiFetch(artistId);
      let note = "Confirmed. Nothing was sent.";
      if (proposal.kind === "command") {
        const executed = await api<{ intent: string; result: Record<string, unknown> }>("/commands/execute", {
          method: "POST",
          json: { intent: proposal.intent, ...(proposal.payload ? { payload: proposal.payload } : {}), dryRun: true }
        });
        const presented = presentCommandResult(executed);
        note = presented.answer;
      } else if (proposal.kind === "recommendation") {
        await api(`/manager/recommendations/${encodeURIComponent(proposal.recommendationId)}/accept`, { method: "POST", json: {} });
        note = "Confirmed in BandDuder. Nothing was emailed or posted.";
      } else if (proposal.kind === "campaign_follow_up") {
        const prepared = await api<{ approvals: { approval: { id: string } }[] }>("/booking-campaigns/follow-ups/prepare", {
          method: "POST",
          json: { recipientIds: [proposal.recipientId], draftOnly: true }
        });
        const id = prepared.approvals[0]?.approval.id;
        note = id ? "Draft saved for approval. Nothing was sent." : "No new draft was prepared. Check Approvals.";
      } else {
        const prepared = await api<{ approval: { id: string } }>(`/quiet-venues/${encodeURIComponent(proposal.opportunityId)}/prepare`, {
          method: "POST",
          json: {}
        });
        note = prepared.approval?.id ? "Draft saved for approval. Nothing was sent." : "No new draft was prepared. Check Approvals.";
      }
      setTurns((current) => current.map((turn) => turn.id === turnId ? { ...turn, proposals: [], text: `${turn.text}\n\n${note}` } : turn));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That step could not be confirmed.");
    } finally {
      setBusy(false);
    }
  }

  async function sendToGrok(turn: Turn) {
    if (!artistId || busy || !asking) return;
    const question = [...turns].reverse().find((item) => item.role === "user")?.text ?? turn.text;
    setBusy(true);
    setError(null);
    try {
      const created = await scopedApiFetch(artistId)<Escalation>("/grokbot/escalations", {
        method: "POST",
        json: {
          kind: turn.grokKind === "other" ? "other" : "research",
          summary: grokHandoffSummary(question, turn.text),
          suggestedByApp: turn.suggestGrokBot === true
        }
      });
      setHandoff(created.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The handoff could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function approveHandoff() {
    if (!artistId || !handoff || busy || !owner) return;
    setBusy(true);
    setError(null);
    try {
      await scopedApiFetch(artistId)(`/grokbot/escalations/${encodeURIComponent(handoff)}/approve`, { method: "POST" });
      setHandoff(null);
      setTurns((current) => [...current, {
        id: `manager-approved-${current.length}`,
        role: "manager",
        text: "Approved. Grok Bot only receives this if the handoff is configured. Venue email still waits for a separate approval."
      }]);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Approval could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  const lastManager = [...turns].reverse().find((turn) => turn.role === "manager");

  return (
    <>
      {/* Phones open Ask Manager from the Ask tab in the bottom bar, so this floating
          button only shows on desktop, where it cannot cover page content. The
          wrapper hides it because .sb-btn-primary sets its own display. */}
      <div className="hidden lg:contents">
        <button
          type="button"
          data-testid="ask-manager-button"
          aria-label={DUDER_LABELS.ask}
          className="sb-btn-primary fixed right-4 bottom-24 z-40 min-h-11 shadow-lg lg:bottom-28"
          onClick={() => {
            dialogRef.current?.showModal();
            setOpen(true);
          }}
        >
          <DuderAvatar size="sm" />
          {DUDER_LABELS.ask}
        </button>
      </div>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="not-open:hidden fixed inset-0 z-50 m-0 h-full max-h-none w-full max-w-none bg-transparent p-0 text-[var(--text-primary)] backdrop:bg-black/65 sm:inset-auto sm:top-0 sm:right-0 sm:h-full sm:w-[min(100vw,28rem)]"
        onClose={() => setOpen(false)}
        onClick={(event) => { if (event.target === event.currentTarget) dialogRef.current?.close(); }}
      >
        <div className="flex h-full flex-col bg-[var(--surface-1)] p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] shadow-2xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <DuderAvatar size="md" />
              <div>
                <h2 id={titleId} className="text-lg font-semibold">{DUDER_LABELS.ask}</h2>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">Questions and directions for this band. A recommendation is advice. A draft stays here until a person approves it. Nothing is sent until that approval is carried out.</p>
              </div>
            </div>
            <button ref={closeRef} type="button" aria-label={`Close ${DUDER_LABELS.ask}`} className="sb-btn-ghost min-h-11 min-w-11" onClick={() => dialogRef.current?.close()}>
              <X className="h-5 w-5" aria-hidden />
            </button>
          </div>
          {!asking ? (
            <p className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-4 text-sm text-[var(--text-secondary)]" role="note">
              Read only. You can look through this band. An owner or member asks the manager and confirms any change.
            </p>
          ) : null}
          <div className="mt-4 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2" aria-live="polite">
            {asking ? (
              <div className="flex min-w-0 flex-wrap gap-2" data-testid="ask-manager-starters">
                {ASK_MANAGER_STARTERS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="min-h-11 min-w-0 max-w-full wrap-anywhere rounded-full border border-[var(--border)] px-3 py-2 text-left text-sm text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)] disabled:opacity-45"
                    disabled={busy}
                    onClick={() => void send(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            ) : null}
            {turns.map((turn) => (
              <article key={turn.id} className={`rounded-xl border p-3 ${turn.role === "user" ? "border-[var(--border)] bg-[var(--surface-0)]" : "border-[var(--accent)]/30 bg-[var(--accent-muted)]"}`}>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">{turn.role === "user" ? "You" : "Duder"}</p>
                <p className="mt-2 whitespace-pre-line break-words text-sm text-[var(--text-primary)]">{turn.text}</p>
                {turn.records?.length ? (
                  <ul className="mt-3 space-y-1 text-sm">
                    {turn.records.map((record) => (
                      <li key={`${turn.id}-${record.id}`}>
                        <a className="break-words text-[var(--accent)] underline" href={record.href}>{record.label}</a>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {turn.proposals?.length ? (
                  <div className="mt-3 flex flex-col gap-2">
                    {turn.proposals.map((proposal) => (
                      <button
                        key={proposalLabelKey(proposal)}
                        type="button"
                        className="sb-btn-secondary min-h-11 justify-start text-left"
                        disabled={busy}
                        onClick={() => void confirm(proposal, turn.id)}
                      >
                        {proposal.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </article>
            ))}
            {lastManager && asking ? (
              <div className={`rounded-xl border p-3 ${lastManager.suggestGrokBot ? "border-amber-400/40 bg-amber-500/10" : "border-[var(--border)]"}`}>
                {lastManager.suggestGrokBot ? <p className="mb-2 text-sm text-amber-100">This may need a look outside BandDuder. An owner still approves before Grok Bot receives it.</p> : null}
                <button type="button" className={`min-h-11 ${lastManager.suggestGrokBot ? "sb-btn-primary" : "sb-btn-secondary"}`} disabled={busy} onClick={() => void sendToGrok(lastManager)}>
                  <Bot className="h-4 w-4" aria-hidden />
                  Send to Grok Bot
                </button>
              </div>
            ) : null}
            {handoff ? (
              <div role="status" className="text-sm text-[var(--text-secondary)]">
                <p>Saved for approval. Nothing goes to Grok Bot until an owner approves it. <a className="text-[var(--accent)] underline" href="/grok-bot">Open Grok Bot</a></p>
                {owner ? (
                  <button type="button" className="sb-btn-secondary mt-2 min-h-11" disabled={busy} onClick={() => void approveHandoff()}>
                    Approve and send this handoff
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {error ? <p role="alert" className="wrap-anywhere text-sm text-red-300">{error}</p> : null}
          {asking ? (
            <form className="mt-3 flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void send(draft); }}>
              <label className="sr-only" htmlFor={inputId}>Message the manager</label>
              <textarea id={inputId} className="sb-input min-h-12 flex-1 resize-y" rows={2} maxLength={4000} value={draft} disabled={busy} placeholder="Ask about the next show, a reply, or a rehearsal…" onChange={(event) => setDraft(event.target.value)} />
              <button type="submit" className="sb-btn-primary min-h-11 shrink-0" disabled={busy || !draft.trim()} aria-label="Send to the manager">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
                Send
              </button>
            </form>
          ) : null}
        </div>
      </dialog>
    </>
  );
}

function proposalLabelKey(proposal: ManagerAssistantProposal | AskStoryBoardProposal) {
  if (proposal.kind === "command") return proposal.intent;
  if (proposal.kind === "recommendation") return proposal.recommendationId;
  if (proposal.kind === "campaign_follow_up") return proposal.recipientId;
  return proposal.opportunityId;
}
