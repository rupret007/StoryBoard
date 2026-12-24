"use client";

import { isEditableSocialReply, socialVoiceBadgeVariant, type SocialInboxApprovalResult, type SocialInboxCategory, type SocialInboxDraftResult, type SocialInboxKind, type SocialInboxList, type SocialInboxRecordResult, type SocialPlatform } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

const CATEGORIES: [SocialInboxCategory, string][] = [
  ["booking", "Booking"],
  ["question", "Question"],
  ["thanks", "Thanks"],
  ["unknown", "Unclear"],
  ["troll", "Troll"],
  ["spam", "Spam"]
];

const PLATFORMS: [SocialPlatform, string][] = [
  ["facebook", "Facebook"],
  ["instagram", "Instagram"],
  ["youtube", "YouTube"]
];

export type SocialInboxPaste = {
  platform: SocialPlatform;
  kind: SocialInboxKind;
  authorLabel: string;
  body: string;
};

const EMPTY_PASTE: SocialInboxPaste = {
  platform: "instagram",
  kind: "comment",
  authorLabel: "",
  body: ""
};

function triageVariant(triage: string): "warning" | "neutral" | "success" | "danger" {
  if (triage === "booking") return "warning";
  if (triage === "thanks") return "success";
  if (triage === "troll" || triage === "spam") return "danger";
  return "neutral";
}

export function SocialInboxCard({ artistId, canManage, isOwner }: { artistId: string; canManage: boolean; isOwner: boolean }) {
  const [list, setList] = useState<SocialInboxList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<SocialInboxCategory | "">("");
  const [selected, setSelected] = useState<string[]>([]);
  const [paste, setPaste] = useState<SocialInboxPaste>(EMPTY_PASTE);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftingId, setDraftingId] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [possibleEdit, setPossibleEdit] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setList(null);
    setError(null);
    setCategory("");
    setSelected([]);
    setPaste(EMPTY_PASTE);
    setSaveError(null);
    setDraftError(null);
    setPossibleEdit(false);
    setApproveError(null);
    scopedApiFetch(artistId)<SocialInboxList>("/manager/social-inbox", { signal: controller.signal })
      .then((value) => { if (active) setList(value); })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : "The social inbox did not load. Reload to try again.");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [artistId]);

  async function load(nextCategory: SocialInboxCategory | "") {
    const path = nextCategory ? `/manager/social-inbox?category=${encodeURIComponent(nextCategory)}` : "/manager/social-inbox";
    const value = await scopedApiFetch(artistId)<SocialInboxList>(path);
    setList(value);
    setCategory(nextCategory);
    setSelected((current) => current.filter((id) => value.items.some((item) => item.kind === "dm" && item.draft?.id === id && isEditableSocialReply(item.draft) && !item.draft.needsJeff && !item.redacted && !item.manualReminder && !item.draft.body.includes("[hidden]"))));
    return value;
  }

  async function changeCategory(next: SocialInboxCategory | "") {
    setError(null);
    try {
      await load(next);
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "The social inbox did not load. Reload to try again.");
    }
  }

  async function record() {
    setSaving(true);
    setSaveError(null);
    setDraftError(null);
    setPossibleEdit(false);
    try {
      const authorLabel = paste.authorLabel.trim();
      const body = paste.body.trim();
      if (!authorLabel || !body) throw new Error("Add a name and the message. Nothing was saved.");
      const saved = await scopedApiFetch(artistId)<SocialInboxRecordResult>("/manager/social-inbox", {
        method: "POST",
        json: { platform: paste.platform, kind: paste.kind, authorLabel, body }
      });
      setPaste((current) => ({ ...current, authorLabel: "", body: "" }));
      setPossibleEdit(saved.possibleEdit === true);
      const recorded = saved.items.find((item) => item.id === saved.recordedId);
      if (saved.recordedId && !recorded?.draft) {
        try {
          await scopedApiFetch(artistId)<SocialInboxDraftResult>(`/manager/social-inbox/${encodeURIComponent(saved.recordedId)}/draft-reply`, { method: "POST", json: {} });
        } catch (failure: unknown) {
          setDraftError(failure instanceof Error ? failure.message : "The item was saved. The reply was not drafted. Nothing was sent.");
        }
      }
      try {
        const value = await load(category);
        if (saved.recordedId && category && !value.items.some((item) => item.id === saved.recordedId)) {
          await load("");
        }
      } catch {
        setSaveError("The item was saved. Reload to see the inbox. Nothing was sent.");
      }
    } catch (failure: unknown) {
      setSaveError(failure instanceof Error ? failure.message : "The inbox item was not saved. Nothing was sent.");
    } finally {
      setSaving(false);
    }
  }

  async function draft(itemId: string) {
    setDraftingId(itemId);
    setDraftError(null);
    try {
      await scopedApiFetch(artistId)<SocialInboxDraftResult>(`/manager/social-inbox/${encodeURIComponent(itemId)}/draft-reply`, { method: "POST", json: {} });
      try {
        const value = await load(category);
        if (category && !value.items.some((item) => item.id === itemId)) {
          await load("");
        }
      } catch {
        setDraftError("The reply was drafted. Reload to see the inbox. Nothing was sent.");
      }
    } catch (failure: unknown) {
      setDraftError(failure instanceof Error ? failure.message : "The reply was not drafted. Nothing was sent.");
    } finally {
      setDraftingId(null);
    }
  }

  async function approve() {
    if (selected.length === 0) return;
    setApproving(true);
    setApproveError(null);
    try {
      await scopedApiFetch(artistId)<SocialInboxApprovalResult>("/manager/social-inbox/approve-selected", {
        method: "POST",
        json: { draftIds: selected }
      });
      setSelected([]);
      try {
        await load(category);
      } catch {
        setApproveError("Those replies were approved. Reload to see the inbox. Nothing was sent.");
      }
    } catch (failure: unknown) {
      setApproveError(failure instanceof Error ? failure.message : "Those replies were not approved. Nothing was sent.");
    } finally {
      setApproving(false);
    }
  }

  return (
    <SocialInboxView
      list={list}
      error={error}
      canManage={canManage}
      isOwner={isOwner}
      category={category}
      onCategory={(next) => { void changeCategory(next); }}
      selected={selected}
      onToggle={(id) => setSelected((current) => current.includes(id) ? current.filter((row) => row !== id) : [...current, id])}
      paste={paste}
      onPaste={setPaste}
      saving={saving}
      saveError={saveError}
      onRecord={() => { void record(); }}
      draftingId={draftingId}
      draftError={draftError}
      possibleEdit={possibleEdit}
      onDraft={(id) => { void draft(id); }}
      approving={approving}
      approveError={approveError}
      onApprove={() => { void approve(); }}
    />
  );
}

export function SocialInboxView({
  list,
  error,
  canManage,
  isOwner,
  category,
  onCategory,
  selected,
  onToggle,
  paste,
  onPaste,
  saving,
  saveError,
  onRecord,
  draftingId,
  draftError,
  possibleEdit,
  onDraft,
  approving,
  approveError,
  onApprove
}: {
  list: SocialInboxList | null;
  error: string | null;
  canManage: boolean;
  isOwner: boolean;
  category: SocialInboxCategory | "";
  onCategory: (category: SocialInboxCategory | "") => void;
  selected: string[];
  onToggle: (draftId: string) => void;
  paste: SocialInboxPaste;
  onPaste: (next: SocialInboxPaste) => void;
  saving: boolean;
  saveError: string | null;
  onRecord: () => void;
  draftingId: string | null;
  draftError: string | null;
  possibleEdit: boolean;
  onDraft: (itemId: string) => void;
  approving: boolean;
  approveError: string | null;
  onApprove: () => void;
}) {
  const voice = list?.voiceKey ?? "unknown";
  // The API sorts by priority. Put the group with the leading item first.
  const groups: [string, SocialInboxList["items"]][] = list ? [
    ["Comment replies", list.items.filter((item) => item.kind === "comment")],
    ["DMs", list.items.filter((item) => item.kind === "dm")]
  ] : [];
  if (list?.items[0]?.kind === "dm") groups.reverse();
  const selectable = selected.filter((id) => list?.items.some((item) => item.kind === "dm" && item.draft?.id === id && isEditableSocialReply(item.draft) && !item.draft.needsJeff && !item.redacted && !item.manualReminder && !item.draft.body.includes("[hidden]")));

  return (
    <section className="min-w-0" aria-labelledby="social-inbox-heading" data-testid="social-inbox" data-voice={voice}>
      <SurfaceCard className="space-y-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="social-inbox-heading" className="text-lg font-semibold">Social inbox</h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
              Daily digest of comments and DMs recorded for this band. Booking and venue messages come first. Nothing is sent.
            </p>
          </div>
          {canManage ? (
            <button
              type="button"
              className="sb-btn-primary min-h-11 shrink-0"
              data-testid="approve-social-replies"
              disabled={approving || saving || selectable.length === 0}
              onClick={onApprove}
            >
              {approving ? "Approving selected" : "Approve selected"}
            </button>
          ) : (
            <p className="text-sm text-[var(--text-secondary)]">You can read this inbox. A member records items and drafts replies. Comment replies need the owner.</p>
          )}
        </div>
        <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{list?.notice ?? "Approving a reply stays in BandDuder. Nothing is sent. Standing auto-rules are off."}</p>
        {canManage ? <p className="text-sm text-[var(--text-secondary)]">Approve selected is for DMs only. Comment replies need the owner.</p> : null}
        {error ? <p className="text-sm text-[var(--danger)]" role="alert">{error}</p> : null}
        {saveError ? <p className="text-sm text-[var(--danger)]" role="alert">{saveError}</p> : null}
        {draftError ? <p className="text-sm text-[var(--danger)]" role="alert">{draftError}</p> : null}
        {possibleEdit ? <p className="text-sm" role="status">This author already has an open comment with different wording. Check whether this is an edit. The earlier comment was kept. Nothing was sent.</p> : null}
        {approveError ? <p className="text-sm text-[var(--danger)]" role="alert">{approveError}</p> : null}
        {!list && !error ? <p className="text-sm text-[var(--text-secondary)]">Checking the social inbox.</p> : null}
        {list ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2" data-testid="social-inbox-voice">
              <Badge variant={socialVoiceBadgeVariant(voice)}>{list.voiceLabel}</Badge>
              <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{list.voiceNote}</p>
            </div>
            <p className="text-sm text-[var(--text-secondary)]">Standing auto-rules are off.</p>
            <label className="block max-w-xs min-w-0">
              <span className="sb-label">Category</span>
              <select
                className="sb-select mt-1"
                data-testid="social-inbox-category"
                value={category}
                onChange={(event) => onCategory(event.target.value as SocialInboxCategory | "")}
              >
                <option value="">All</option>
                {CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {list.truncated ? <p className="text-sm text-[var(--text-secondary)]">Older items are not in this digest.</p> : null}
            {list.emptyDetail ? <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{list.emptyDetail}</p> : null}
            {list.items.length > 0 ? (
              <div className="space-y-4" data-testid="social-inbox-items">
                {groups.map(([heading, rows]) => rows.length === 0 ? null : (
                  <section key={heading} className="space-y-2">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">{heading}</h3>
                    <ul className="space-y-3">
                {rows.map((item) => {
                  const draft = item.draft;
                  const canCheck = Boolean(canManage && item.kind === "dm" && draft && isEditableSocialReply(draft) && !draft.needsJeff && !item.redacted && !item.manualReminder && !draft.body.includes("[hidden]"));
                  const canRedraft = Boolean(canManage && (
                    !draft
                    || (item.kind === "dm" && draft && isEditableSocialReply(draft))
                    || (item.kind === "comment" && !draft.approvalRequestId && (
                      draft.status === "drafted"
                      || (draft.status === "skipped" && !draft.ownerReviewOnly)
                    ))
                    || (draft.ownerReviewOnly && draft.status === "drafted" && !draft.approvalRequestId)
                  ));
                  return (
                    <li key={item.id} className="min-w-0 rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-0)] p-3" data-testid="social-inbox-item" data-triage={item.triage} data-platform={item.platform}>
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {canCheck && draft ? (
                          <label className="inline-flex min-h-11 min-w-11 items-center gap-2 text-sm text-[var(--text-primary)]">
                            <input
                              type="checkbox"
                              className="size-5"
                              data-testid={`select-social-reply-${draft.id}`}
                              checked={selected.includes(draft.id)}
                              onChange={() => onToggle(draft.id)}
                            />
                            <span>Select</span>
                          </label>
                        ) : null}
                        <Badge variant={triageVariant(item.triage)}>{item.triageLabel}</Badge>
                        <p className="text-sm text-[var(--text-secondary)]">{`${item.platformLabel} ${item.kindLabel}`}</p>
                        <p className="text-sm text-[var(--text-secondary)]">Account unverified.</p>
                        {item.manualReminder ? <Badge variant="neutral">Manual reminder</Badge> : null}
                      </div>
                      <p className="mt-2 text-sm font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.authorLabel}</p>
                      <p className="mt-1 text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.body}</p>
                      {item.redacted ? <p className="mt-1 text-sm text-[var(--text-secondary)]">Some stored text was hidden.</p> : null}
                      {draft ? (
                        <div className="mt-3 min-w-0 space-y-1">
                          <p className="text-sm text-[var(--text-secondary)]">{`${draft.statusLabel}. ${list.voiceLabel} voice.`}</p>
                          <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]" data-testid={`social-reply-${draft.id}`}>{draft.body}</p>
                          {draft.needsJeff ? (
                            <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]" data-testid="social-inbox-needs-jeff">
                              <Badge variant="warning">Needs Jeff</Badge>
                              {` ${draft.unknownFacts.join(", ")}. This reply does not invent those facts.`}
                            </p>
                          ) : null}
                          {isOwner && item.kind === "comment" && !draft.approvalRequestId && !item.manualReminder && !item.redacted
                            && !draft.body.includes("[hidden]")
                            && ((draft.status === "drafted" && (draft.ownerReviewOnly || draft.willReply))
                              || (draft.status === "pending_approval" && draft.ownerReviewOnly)) ? (
                            <a className="sb-btn-secondary mt-3 inline-flex" href={`/social/review/${encodeURIComponent(draft.id)}`}>Review reply</a>
                          ) : null}
                          {draft.status === "failed" ? (
                            <p className="text-sm text-[var(--text-primary)]">Check the original conversation before replying. Delivery is uncertain.</p>
                          ) : null}
                          {draft.status === "needs_check" ? (
                            <p className="text-sm text-[var(--text-primary)]">The approval record needs checking. Check the original conversation before replying.</p>
                          ) : null}
                          {draft.status === "approved" ? <p className="text-sm text-[var(--text-primary)]">Approved in BandDuder. Nothing was sent.</p> : null}
                        </div>
                      ) : <p className="mt-3 text-sm text-[var(--text-secondary)]">No reply drafted yet.</p>}
                      {item.manualReminder ? <p className="mt-2 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">Manual reminder. BandDuder does not reply on TikTok.</p> : null}
                      {canRedraft ? (
                        <button
                          type="button"
                          className="sb-btn-secondary mt-3 min-h-11"
                          data-testid={`draft-social-reply-${item.id}`}
                          disabled={draftingId === item.id || saving || approving}
                          onClick={() => onDraft(item.id)}
                        >
                          {draftingId === item.id ? "Drafting reply" : draft ? "Draft reply again" : "Draft reply"}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
                    </ul>
                  </section>
                ))}
              </div>
            ) : null}
            {canManage && selectable.length > 0 ? (
              <p className="text-sm text-[var(--text-secondary)]">{`${selectable.length} ${selectable.length === 1 ? "reply" : "replies"} selected. Approve stays in BandDuder.`}</p>
            ) : null}
          </div>
        ) : null}
        {canManage ? (
          <form className="grid grid-cols-1 gap-3 border-t border-[var(--border)] pt-4 sm:grid-cols-2" data-testid="record-social-inbox-form" onSubmit={(event) => { event.preventDefault(); onRecord(); }}>
            <label className="block min-w-0">
              <span className="sb-label">Platform</span>
              <select className="sb-select mt-1" value={paste.platform} onChange={(event) => onPaste({ ...paste, platform: event.target.value as SocialPlatform })}>
                {PLATFORMS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="block min-w-0">
              <span className="sb-label">Kind</span>
              <select className="sb-select mt-1" value={paste.kind} onChange={(event) => onPaste({ ...paste, kind: event.target.value as SocialInboxKind })}>
                <option value="comment">Comment</option>
                <option value="dm">DM</option>
              </select>
            </label>
            <label className="block min-w-0 sm:col-span-2">
              <span className="sb-label">From</span>
              <input className="sb-input mt-1" maxLength={80} value={paste.authorLabel} onChange={(event) => onPaste({ ...paste, authorLabel: event.target.value })} />
            </label>
            <label className="block min-w-0 sm:col-span-2">
              <span className="sb-label">Message</span>
              <textarea className="sb-input mt-1 min-h-24" maxLength={2000} value={paste.body} onChange={(event) => onPaste({ ...paste, body: event.target.value })} />
            </label>
            <div className="sm:col-span-2">
              <button type="submit" className="sb-btn-secondary min-h-11" data-testid="record-social-inbox" disabled={saving}>
                {saving ? "Recording item" : "Record inbox item"}
              </button>
              <p className="mt-2 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">Paste a comment or DM. Choose Comment for a public comment. BandDuder drafts a local reply for review. This does not call Facebook, Instagram, or YouTube.</p>
            </div>
          </form>
        ) : null}
      </SurfaceCard>
    </section>
  );
}
