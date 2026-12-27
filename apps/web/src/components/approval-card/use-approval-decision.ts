"use client";

import { GMAIL_NOT_CONNECTED, type ApprovalCard, type ApprovalDecisionInput, type ApprovalMessage } from "@storyboard/shared";
import { useEffect, useRef, useState } from "react";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";

type Operation = ApprovalDecisionInput["decision"] | "edit" | "refresh";
type HistoryRow = { id: string; kind: string; expectedRevision: number; outcome: string };

export function useApprovalDecision(artistId: string, approvalId: string) {
  const [card, setCard] = useState<ApprovalCard>();
  const [draft, setDraft] = useState<ApprovalMessage>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<HistoryRow[]>();
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const lock = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const path = "/approvals/" + encodeURIComponent(approvalId);
  const api = scopedApiFetch(artistId);

  function verify(next: ApprovalCard) {
    if (next.artistId !== artistId || next.approvalId !== approvalId || !next.contentHash) throw new Error();
    return next;
  }

  useEffect(() => {
    // A new artistId/approvalId is a different draft. Clear the previous one's state
    // immediately so a stale draft, history, or banner never carries over while the
    // fresh card loads.
    setCard(undefined);
    setDraft(undefined);
    setHistory(undefined);
    setNeedsRefresh(false);
    setNotice("");
    const abort = new AbortController();
    scopedApiFetch(artistId)<ApprovalCard>(path + "/card", { cache: "no-store", signal: abort.signal })
      .then(next => {
        if (next.artistId !== artistId || next.approvalId !== approvalId || !next.contentHash) throw new Error();
        if (!abort.signal.aborted) setCard(next);
      }).catch(() => { if (!abort.signal.aborted) setNotice("Could not load this draft. Refresh to try again."); });
    return () => abort.abort();
  }, [artistId, approvalId, path]);

  // Clears the "review before approving" hold left by a stale-revision reload.

  function acknowledgeRefresh() {
    if (!card || lock.current) return;
    setNeedsRefresh(false);
    setNotice("");
  }

  async function run(operation: Operation) {
    if (lock.current) return;
    if (operation !== "refresh") {
      if (!card || needsRefresh) return;
      if (operation === "edit") {
        if (!draft || !card.canEdit) return;
      } else if (draft || !card.canDecide || (operation !== "reject" && !["pass", "warn"].includes(card.report?.verdict)) ||
          (operation !== "reject" && card.mailboxChanged) || (operation === "approve_and_send" && !card.canSend)) return;
    }
    lock.current = true;
    setBusy(true);
    setHistory(undefined);
    setNotice("");
    const read = async () => verify(await api<ApprovalCard>(path + "/card", { cache: "no-store" }));
    try {
      if (operation === "refresh" || !card) {
        const next = await read();
        setCard(next);
        if (needsRefresh || (card && next.revision !== card.revision)) {
          setNeedsRefresh(true);
          setNotice(`Updated to revision ${next.revision} - review before approving.` +
            (draft ? " Your unsaved text is preserved below." : ""));
          return;
        }
        setNotice(draft ? "Latest revision loaded. Your unsaved text is below the saved message." : "Latest revision loaded.");
      } else {
        const next = verify(await api<ApprovalCard>(path + "/card", { method: "PATCH", json: {
          decision: operation, expectedRevision: card.revision, contentHash: card.contentHash, mailbox: card.mailbox,
          idempotencyKey: crypto.randomUUID(), ...(operation === "edit" ? draft : {})
        } }));
        setCard(next);
        setDraft(undefined);
        setNotice(operation === "edit" ? "Saved. Review the revised message and checks."
          : operation !== "reject" && next.delivery === "uncertain" ? "Delivery uncertain. Check Gmail before retrying."
          : "Decision recorded.");
      }
      setNeedsRefresh(false);
    } catch (failure) {
      // The API refuses before it records anything, so the reviewed draft is still current.
      if (failure instanceof ApiHttpError && failure.status === 400 && failure.message === GMAIL_NOT_CONNECTED) {
        setNotice(GMAIL_NOT_CONNECTED);
        return;
      }
      const stale = failure instanceof ApiHttpError && failure.status === 409;
      setNeedsRefresh(true);
      try {
        const next = await read();
        setCard(next);
        setNotice((stale ? `Updated to revision ${next.revision} — review before approving.` : "Could not confirm the change. Check the current status before trying again.") +
          (draft ? " Your unsaved text is preserved below." : ""));
      } catch {
        setCard(undefined);
        setNotice("Could not verify the latest revision. Refresh before continuing.");
      }
    } finally {
      lock.current = false;
      setBusy(false);
      heading.current?.focus();
    }
  }

  async function toggleHistory() {
    if (lock.current || !card?.canReadHistory) return;
    if (history) { setHistory(undefined); return; }
    lock.current = true;
    setBusy(true);
    try { setHistory(await api<HistoryRow[]>(path + "/decisions", { cache: "no-store" })); }
    catch { setNotice("Decision history is unavailable."); }
    finally { lock.current = false; setBusy(false); }
  }
  return { card, draft, setDraft, busy, notice, run, heading, history, toggleHistory, needsRefresh, acknowledgeRefresh };
}
