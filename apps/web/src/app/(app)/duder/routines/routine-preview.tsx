"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  bandRoutinePreviewSchema, bandRoutineTrialResultSchema, describeRoutineTrialCoverage,
  isBandRoutineEvidenceHash
} from "@storyboard/shared";
import { EmptyState, SurfaceCard } from "@storyboard/ui";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";

type Campaign = { id: string; name: string };
type Routine = {
  id: string;
  version: number;
  status: "preview";
  evidenceHash: string;
  sourceText?: string;
  campaign: Campaign | null;
  timeZone: string;
  nextOccurrence: string | null;
  nextOccurrenceAt?: string | null;
  neverSendsOnItsOwn: true;
  neverSendsLabel?: string;
  activationAvailable: false;
  dailyCap: number;
  stopConditions: string[];
};
type Clarification = {
  status: "needs_clarification";
  clarification: { kind: string; question: string; options?: Campaign[] };
};
type Trial = {
  qualifiedCount: number;
  skippedCount: number;
  scannedCount: number;
  truncated: boolean;
  summary: string;
  skipped: { reason: string }[];
  announcement: string;
  hold?: string | null;
};

const EXAMPLE = "Every Monday at 9 check OKC replies and draft follow-ups.";
const field = "sb-input mt-1 min-h-11";
const primary = "sb-btn-primary min-h-11 min-w-11";
const secondary = "sb-btn-secondary min-h-11 min-w-11";

function readPreview(value: unknown): Routine | null {
  const parsed = bandRoutinePreviewSchema.safeParse(value);
  if (!parsed.success || parsed.data.activationAvailable !== false) return null;
  if (!isBandRoutineEvidenceHash(parsed.data.evidenceHash)) return null;
  return parsed.data as Routine;
}

function readTrial(value: unknown): Trial | null {
  const parsed = bandRoutineTrialResultSchema.safeParse(value);
  return parsed.success ? parsed.data as Trial : null;
}

function previewIsStale(preview: Routine, now = Date.now()) {
  if (!preview.nextOccurrenceAt) return true;
  const instant = Date.parse(preview.nextOccurrenceAt);
  return !Number.isFinite(instant) || instant <= now;
}

export function RoutinePreview({ artistId, canManage }: { artistId: string; canManage: boolean }) {
  const api = scopedApiFetch(artistId);
  const requestGen = useRef(0);
  const actionGen = useRef(0);
  const [readyArtist, setReadyArtist] = useState<string | null>(null);
  const ready = readyArtist === artistId;
  const [text, setText] = useState("");
  const [routines, setRoutines] = useState<Routine[] | null>(null);
  const [listError, setListError] = useState("");
  const [preview, setPreview] = useState<Routine | null>(null);
  const [clarification, setClarification] = useState<Clarification["clarification"] | null>(null);
  const [trial, setTrial] = useState<Trial | null>(null);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);

  function resetDraft() {
    setPreview(null);
    setClarification(null);
    setTrial(null);
    setStale(false);
  }

  async function loadRoutines(generation: number) {
    setListError("");
    try {
      const rows = await api<unknown[]>("/routines");
      if (generation !== requestGen.current) return;
      const parsed = rows.map(readPreview).filter((row): row is Routine => row !== null);
      setRoutines((current) => {
        const saved = current ?? [];
        const ids = new Set(saved.map(row => row.id));
        return [...saved, ...parsed.filter(row => !ids.has(row.id))];
      });
    } catch {
      if (generation !== requestGen.current) return;
      setListError("Could not load routines. Try again.");
    }
  }

  useEffect(() => {
    requestGen.current += 1;
    const generation = requestGen.current;
    // Accept typing only after this band's editor has attached its handlers
    // and cleared the previous draft. The list may still be loading.
    setText("");
    setReadyArtist(artistId);
    setRoutines(null);
    setListError("");
    resetDraft();
    setError("");
    setBusy(false);
    void loadRoutines(generation);
    return () => { requestGen.current += 1; actionGen.current += 1; };
  }, [artistId]);

  function editText(next: string) {
    actionGen.current += 1;
    setBusy(false);
    setText(next);
    resetDraft();
    setError("");
  }

  async function compile(event?: FormEvent, campaignId?: string) {
    event?.preventDefault();
    if (!ready) return;
    if (!canManage) {
      setError("Viewers can read routines. Ask a member to compile or try one.");
      return;
    }
    if (campaignId) {
      const allowed = clarification?.kind === "campaign"
        && (clarification.options ?? []).some((option) => option.id === campaignId);
      if (!allowed) {
        setError("Choose one of the matched campaigns. Nothing was scheduled.");
        return;
      }
    }
    const generation = ++actionGen.current;
    setBusy(true);
    setError("");
    setPreview(null);
    setTrial(null);
    setStale(false);
    setClarification(null);
    try {
      const result = await api<Routine | Clarification>("/routines/compile", {
        method: "POST",
        json: campaignId ? { text, clarification: { campaignId } } : { text }
      });
      if (generation !== actionGen.current) return;
      if (result && typeof result === "object" && "status" in result && result.status === "needs_clarification") {
        const options = result.clarification.kind === "campaign"
          ? (result.clarification.options ?? []).filter((option) => option.id && option.name)
          : [];
        setClarification({ ...result.clarification, options });
        setPreview(null);
        return;
      }
      const saved = readPreview(result);
      if (!saved) {
        setError("Could not review that routine. Nothing was scheduled.");
        return;
      }
      setPreview(saved);
      setStale(previewIsStale(saved));
      setRoutines((rows) => [saved, ...(rows ?? []).filter((row) => row.id !== saved.id)]);
    } catch (caught) {
      if (generation !== actionGen.current) return;
      const message = caught instanceof Error ? caught.message : "";
      const denied = caught instanceof ApiHttpError && caught.status === 403
        || /permission|403|Insufficient/i.test(message);
      setError(denied
        ? "You do not have permission to compile routines."
        : "Could not review that routine. Nothing was scheduled.");
    } finally {
      if (generation === actionGen.current) setBusy(false);
    }
  }

  async function runTrial() {
    if (!preview?.campaign || !canManage || stale || previewIsStale(preview)) {
      if (preview) {
        setStale(true);
        setError("This preview is out of date. Review the routine again before trying it.");
      }
      return;
    }
    const generation = ++actionGen.current;
    setBusy(true);
    setError("");
    setTrial(null);
    try {
      const result = await api<unknown>(`/routines/${preview.id}/trial`, {
        method: "POST",
        json: { expectedVersion: preview.version, expectedEvidenceHash: preview.evidenceHash }
      });
      if (generation !== actionGen.current) return;
      const parsed = readTrial(result);
      if (!parsed) {
        setError("Could not run that trial. Nothing was scheduled.");
        return;
      }
      setTrial(parsed);
    } catch (caught) {
      if (generation !== actionGen.current) return;
      if (caught instanceof ApiHttpError && caught.status === 409) {
        setStale(true);
        setTrial(null);
        setError("This preview is out of date. Review the routine again before trying it.");
        return;
      }
      const message = caught instanceof Error ? caught.message : "";
      setError((caught instanceof ApiHttpError && caught.status === 403) || /permission|403|Insufficient/i.test(message)
        ? "You do not have permission to try routines."
        : "Could not run that trial. Nothing was scheduled.");
    } finally {
      if (generation === actionGen.current) setBusy(false);
    }
  }

  function openSaved(row: Routine) {
    actionGen.current += 1;
    setBusy(false);
    setPreview(row);
    setClarification(null);
    setTrial(null);
    setError("");
    setStale(previewIsStale(row));
    if (row.sourceText) setText(row.sourceText);
  }

  function cancelClarification() {
    actionGen.current += 1;
    setBusy(false);
    setClarification(null);
    setError("");
  }

  function onSentenceKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape" && clarification) {
      event.preventDefault();
      cancelClarification();
    }
  }

  const matchedOptions = clarification?.kind === "campaign" ? (clarification.options ?? []) : [];
  const canTrial = Boolean(canManage && preview?.campaign && !stale && !previewIsStale(preview) && isBandRoutineEvidenceHash(preview.evidenceHash));

  return (
    <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
      <SurfaceCard>
        <section className="space-y-3" aria-labelledby="routine-compile-heading">
          <h2 id="routine-compile-heading" className="text-lg font-semibold">Review a routine</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Example: {EXAMPLE}
          </p>
          {canManage ? (
            <form className="space-y-3" onSubmit={(event) => void compile(event)}>
              <label className="block">
                <span className="sb-label">Routine sentence</span>
                <textarea
                  className={field}
                  disabled={!ready}
                  value={ready ? text : ""}
                  maxLength={280}
                  placeholder={ready ? EXAMPLE : "Loading routine editor…"}
                  onChange={(event) => editText(event.target.value)}
                  onKeyDown={onSentenceKey}
                  aria-describedby="routine-help"
                />
              </label>
              <p id="routine-help" className="sr-only">Preview only. Nothing is scheduled.</p>
              <button className={primary} type="submit" disabled={!ready || busy || !text.trim()}>Review routine</button>
            </form>
          ) : (
            <p role="status" className="text-sm text-[var(--text-secondary)]">Viewers can read routines. Compiling and trials stay with members.</p>
          )}
          {clarification ? (
            <div className="space-y-3" role="status">
              <p>{clarification.question}</p>
              {matchedOptions.length ? (
                <div className="flex flex-col gap-2">
                  {matchedOptions.map((option) => (
                    <button
                      key={option.id}
                      className={secondary}
                      type="button"
                      disabled={busy}
                      onClick={() => void compile(undefined, option.id)}
                    >
                      {option.name}
                    </button>
                  ))}
                </div>
              ) : clarification.kind === "campaign" ? (
                <p className="text-sm text-[var(--text-secondary)]">No matched campaign is available to choose. Create or rename a campaign in this band, then review the sentence again.</p>
              ) : null}
              <button className={secondary} type="button" onClick={cancelClarification}>Cancel</button>
            </div>
          ) : null}
          {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
          {listError ? (
            <div className="space-y-3">
              <p role="alert" className="text-sm text-[var(--danger)]">{listError}</p>
              <button className={secondary} type="button" onClick={() => void loadRoutines(requestGen.current)}>Retry</button>
            </div>
          ) : null}
        </section>
      </SurfaceCard>

      {routines === null && !listError ? (
        <p role="status" className="text-sm text-[var(--text-secondary)]">Loading routines.</p>
      ) : null}

      {preview ? (
        <SurfaceCard>
          <section className="space-y-3" aria-labelledby="routine-preview-heading" role="region">
            <h2 id="routine-preview-heading" className="text-lg font-semibold">Matched rule</h2>
            <p>Campaign: {preview.campaign?.name ?? "No campaign matched"}</p>
            {!preview.campaign ? (
              <p role="status">This campaign is no longer available. Review the routine again with a current campaign.</p>
            ) : null}
            <p>Timezone: {preview.timeZone}</p>
            <p>Next occurrence: {preview.nextOccurrence ?? "Unknown"}</p>
            <p className="font-semibold">{preview.neverSendsLabel ?? "Never sends on its own"}</p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--text-secondary)]">
              {preview.stopConditions.filter((condition) => condition !== (preview.neverSendsLabel ?? "Never sends on its own")).map((condition) => <li key={condition}>{condition}</li>)}
            </ul>
            {stale || previewIsStale(preview) ? (
              <p role="status" className="text-sm text-[var(--warning)]">This preview is out of date. Review the routine again before trying it.</p>
            ) : null}
            <p className="text-sm text-[var(--text-muted)]">Activation is not available. Nothing is scheduled.</p>
            {canManage ? (
              <button className={primary} type="button" onClick={() => void runTrial()} disabled={busy || !canTrial}>Try it now</button>
            ) : null}
          </section>
        </SurfaceCard>
      ) : null}

      {trial ? (
        <SurfaceCard>
          <section className="space-y-3" aria-labelledby="routine-trial-heading" role="region">
            <h2 id="routine-trial-heading" className="text-lg font-semibold">Trial result</h2>
            <p role="status" aria-live="polite">{trial.announcement || trial.summary}</p>
            <p>{describeRoutineTrialCoverage(trial.truncated, trial.scannedCount)}</p>
            {trial.truncated ? (
              <p role="status">This trial is truncated. More records were not checked.</p>
            ) : null}
            {trial.hold ? <p>{trial.hold}. Nothing was sent.</p> : null}
            {trial.skipped.length ? (
              <ul className="list-disc space-y-1 pl-5">
                {trial.skipped.map((row, index) => <li key={`${row.reason}-${index}`}>{row.reason}</li>)}
              </ul>
            ) : <p>No records were skipped.</p>}
          </section>
        </SurfaceCard>
      ) : null}

      {routines && routines.length > 0 ? (
        <SurfaceCard>
          <section className="space-y-3" aria-labelledby="routine-list-heading">
            <h2 id="routine-list-heading" className="text-lg font-semibold">Saved previews</h2>
            <ul className="space-y-2">
              {routines.map((row) => (
                <li key={row.id}>
                  <button
                    className={`${secondary} w-full justify-start text-left`}
                    type="button"
                    onClick={() => openSaved(row)}
                  >
                    {(row.sourceText ?? "Saved routine") + " · " + (row.campaign?.name ?? "No campaign matched")}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </SurfaceCard>
      ) : null}

      {routines && routines.length === 0 && !preview && !listError ? (
        <EmptyState title="No routines yet" description="Review a sentence to save a preview for this band. Nothing is scheduled." />
      ) : null}
    </div>
  );
}
