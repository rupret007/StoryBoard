"use client";

import { bandRulesPatchSchema, unconstrainedRegionCities, WEEKDAY_NAMES } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

type PlaybookEntry = { topic: string; answer: string };
type Rules = {
  currency: string; feeFloorMinor: number | null; maxDriveMinutes: number | null; preferredNights: number[];
  setLengthMinutes: number | null; backlineNotes: string | null; merchCutPercent: number | null;
  showsPerMonthGoal: number | null; regions: string[]; playbook: PlaybookEntry[];
};
export type BandRulesView = { rules: Rules; configured: boolean; approved: boolean; approvedAt: string | null; updatedAt: string | null; facts: string[] };

type Draft = {
  currency: string; feeFloor: string; maxDrive: string; nights: number[]; setLength: string; backline: string;
  merchCut: string; showsPerMonth: string; regions: string; playbook: PlaybookEntry[];
};

const blank = (value: number | null) => (value === null ? "" : String(value));
function toDraft(rules: Rules): Draft {
  return {
    currency: rules.currency, feeFloor: rules.feeFloorMinor === null ? "" : String(rules.feeFloorMinor / 100), maxDrive: blank(rules.maxDriveMinutes),
    nights: [...rules.preferredNights], setLength: blank(rules.setLengthMinutes), backline: rules.backlineNotes ?? "",
    merchCut: blank(rules.merchCutPercent), showsPerMonth: blank(rules.showsPerMonthGoal), regions: rules.regions.join(", "),
    playbook: rules.playbook.map((entry) => ({ ...entry }))
  };
}

/** Whole numbers only; empty means "not set". Returns undefined when the text is not a number. */
function wholeOrNull(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

const RULE_INPUT_HELP: Partial<Record<keyof Rules, string>> = {
  currency: "Enter a three-letter currency code such as USD.",
  feeFloorMinor: "Enter a smaller fee floor in the selected currency.",
  maxDriveMinutes: "Enter a drive limit from 0 to 2,880 minutes.",
  setLengthMinutes: "Enter a set length from 1 to 600 minutes.",
  backlineNotes: "Use neutral wording in Backline notes and keep the note to 2,000 characters or fewer.",
  merchCutPercent: "Enter a merch cut from 0 to 100 percent.",
  showsPerMonthGoal: "Enter a monthly show goal from 0 to 60.",
  regions: "Enter up to 20 different regions separated by commas. Keep each name to 100 characters or fewer.",
  playbook: "Use neutral wording in the answers. Keep each topic to 200 characters or fewer and each answer to 4,000 or fewer."
};

function rulesError(cause: unknown, action: "save" | "approve") {
  const status = cause && typeof cause === "object" && "status" in cause ? cause.status : undefined;
  if (status === 401) return "Sign in to StoryBoard again, then reopen your band’s booking rules.";
  if (status === 403) {
    return action === "approve" ? "Ask an owner of this band to approve the rules."
      : "Ask an owner or member of this band to save the rules.";
  }
  if (status === 429) return "Wait a minute, then check the saved rules before trying again.";
  return action === "approve"
    ? "StoryBoard couldn’t confirm approval. Refresh this page and review the saved rules before approving again."
    : "StoryBoard couldn’t confirm the save. Copy your edits, then refresh this page to check the saved rules.";
}

/** The band's booking rules. Starts empty; nothing is filled in for the band. */
export function BandRulesCard({ artistId, canManage, isOwner, initial }: {
  artistId: string | null; canManage: boolean; isOwner: boolean; initial: BandRulesView | null;
}) {
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState<Draft | null>(initial ? toDraft(initial.rules) : null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!view || !draft) {
    return (
      <SurfaceCard>
        <h2 className="text-lg font-semibold">Booking rules</h2>
        <p role="alert" className="mt-2 text-sm text-amber-100">StoryBoard couldn’t load the booking rules. Refresh this page to try again.</p>
      </SurfaceCard>
    );
  }

  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setMessage(null);
    setError(null);
  };
  const hasUnsavedChanges = JSON.stringify(draft) !== JSON.stringify(toDraft(view.rules));

  async function save() {
    if (!draft) return;
    const fee = draft.feeFloor.trim() ? Number(draft.feeFloor) : null;
    const numbers = { maxDriveMinutes: wholeOrNull(draft.maxDrive), setLengthMinutes: wholeOrNull(draft.setLength), merchCutPercent: wholeOrNull(draft.merchCut), showsPerMonthGoal: wholeOrNull(draft.showsPerMonth) };
    if ((fee !== null && (!Number.isFinite(fee) || fee < 0)) || Object.values(numbers).some((value) => value === undefined)) {
      setError("Use plain numbers, like 400 for the fee floor or 90 for minutes. Leave a box empty if it is not set.");
      return;
    }
    const playbook = draft.playbook.map(({ topic, answer }) => ({ topic: topic.trim(), answer: answer.trim() }));
    if (playbook.some(({ topic, answer }) => Boolean(topic) !== Boolean(answer))) {
      setError("Fill in both the topic and the answer, or remove the unfinished answer before saving.");
      return;
    }
    const json = {
      currency: draft.currency.trim().toUpperCase() || "USD",
      feeFloorMinor: fee === null ? null : Math.round(fee * 100),
      ...numbers,
      preferredNights: [...draft.nights].sort((a, b) => a - b),
      backlineNotes: draft.backline.trim() || null,
      regions: draft.regions.split(",").map((region) => region.trim()).filter(Boolean),
      playbook: playbook.filter(({ topic }) => topic)
    };
    const parsed = bandRulesPatchSchema.safeParse(json);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0] as keyof Rules | undefined;
      setError((field && RULE_INPUT_HELP[field]) || "Review the booking rules and correct the entries before saving.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const saved = await scopedApiFetch(artistId)<BandRulesView>("/band-rules", { method: "PATCH", json: parsed.data });
      setView(saved);
      setDraft(toDraft(saved.rules));
      setMessage(isOwner ? "Saved. Approve the rules when they look right." : "Saved. An owner needs to approve the changes.");
    } catch (cause) {
      setError(rulesError(cause, "save"));
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!view?.updatedAt || hasUnsavedChanges) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const approved = await scopedApiFetch(artistId)<BandRulesView>("/band-rules/approve", { method: "POST", json: { updatedAt: view.updatedAt } });
      setView(approved);
      setMessage("Booking rules approved. StoryBoard will use this saved version to check offers.");
    } catch (cause) {
      setError(rulesError(cause, "approve"));
    } finally {
      setBusy(false);
    }
  }

  const status = !view.configured ? ["neutral", "Not set yet"] : view.approved ? ["success", "Approved by an owner"] : ["warning", "Waiting for owner approval"];
  const editable = canManage && !busy;
  const bareCities = unconstrainedRegionCities(draft.regions.split(",").map((region) => region.trim()).filter(Boolean));
  const regionHint = bareCities.length
    ? `${bareCities.length === 1 ? bareCities[0] : `${bareCities.slice(0, -1).join(", ")} and ${bareCities.at(-1)}`} ${bareCities.length === 1 ? "has" : "have"} no state, so ${bareCities.length === 1 ? "it matches" : "each one matches"} that city in every state. Add the state on that city, such as ${bareCities[0]}, TX.`
    : null;

  return (
    <SurfaceCard>
      <section aria-labelledby="band-rules-heading" data-testid="band-rules">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="band-rules-heading" className="text-lg font-semibold">Booking rules</h2>
          <Badge variant={status[0] as "neutral" | "success" | "warning"}>{status[1]}</Badge>
        </div>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">Your own numbers for offers and drafts. Leave anything you have not decided empty; StoryBoard never fills these in for you.</p>
        {view.facts.length ? (
          <ul className="mt-3 list-disc pl-5 text-sm">{view.facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--text-secondary)]">No rules set yet.</p>
        )}
        <form className="mt-4 grid gap-3 text-sm sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <label className="grid gap-1">Fee floor<input className="sb-input" inputMode="decimal" disabled={!editable} value={draft.feeFloor} onChange={(event) => set({ feeFloor: event.target.value })} placeholder="Not set" /></label>
          <label className="grid gap-1">Currency<input className="sb-input" maxLength={3} disabled={!editable} value={draft.currency} onChange={(event) => set({ currency: event.target.value })} /></label>
          <label className="grid gap-1">Longest drive (minutes)<input className="sb-input" inputMode="numeric" disabled={!editable} value={draft.maxDrive} onChange={(event) => set({ maxDrive: event.target.value })} placeholder="Not set" /></label>
          <label className="grid gap-1">Usual set length (minutes)<input className="sb-input" inputMode="numeric" disabled={!editable} value={draft.setLength} onChange={(event) => set({ setLength: event.target.value })} placeholder="Not set" /></label>
          <label className="grid gap-1">Merch cut the band accepts (%)<input className="sb-input" inputMode="numeric" disabled={!editable} value={draft.merchCut} onChange={(event) => set({ merchCut: event.target.value })} placeholder="Not set" /></label>
          <label className="grid gap-1">Shows a month (goal)<input className="sb-input" inputMode="numeric" disabled={!editable} value={draft.showsPerMonth} onChange={(event) => set({ showsPerMonth: event.target.value })} placeholder="Not set" /></label>
          <label className="grid gap-1 sm:col-span-2">Regions (comma separated)<input className="sb-input" disabled={!editable} value={draft.regions} onChange={(event) => set({ regions: event.target.value })} placeholder="Not set" />{regionHint ? <span className="text-sm text-[var(--text-secondary)]">{regionHint}</span> : null}</label>
          <label className="grid gap-1 sm:col-span-2">Backline notes<textarea className="sb-input" disabled={!editable} value={draft.backline} maxLength={2000} onChange={(event) => set({ backline: event.target.value })} placeholder="Not set" /></label>
          <fieldset className="sm:col-span-2">
            <legend>Preferred nights</legend>
            <div className="mt-1 flex flex-wrap gap-3">
              {WEEKDAY_NAMES.map((name, night) => (
                <label key={name} className="inline-flex items-center gap-1">
                  <input type="checkbox" disabled={!editable} checked={draft.nights.includes(night)}
                    onChange={() => set({ nights: draft.nights.includes(night) ? draft.nights.filter((value) => value !== night) : [...draft.nights, night] })} />
                  {name}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="grid gap-2 sm:col-span-2">
            <legend>Approved answers</legend>
            {draft.playbook.length === 0 ? <p className="text-[var(--text-secondary)]">None yet. Add the answers you give venues again and again.</p> : null}
            {draft.playbook.map((entry, index) => (
              <div key={index} className="grid gap-1 rounded-lg border border-[var(--border-subtle)] p-2">
                <input className="sb-input" aria-label={`Topic ${index + 1}`} disabled={!editable} value={entry.topic} placeholder="Topic, like Backline"
                  onChange={(event) => set({ playbook: draft.playbook.map((item, at) => (at === index ? { ...item, topic: event.target.value } : item)) })} />
                <textarea className="sb-input" aria-label={`Answer ${index + 1}`} disabled={!editable} value={entry.answer} maxLength={4000}
                  onChange={(event) => set({ playbook: draft.playbook.map((item, at) => (at === index ? { ...item, answer: event.target.value } : item)) })} />
                {editable ? <button type="button" className="sb-btn-secondary min-h-11 justify-self-start" onClick={() => set({ playbook: draft.playbook.filter((_, at) => at !== index) })}>Remove</button> : null}
              </div>
            ))}
            {editable && draft.playbook.length < 50 ? (
              <button type="button" className="sb-btn-secondary min-h-11 justify-self-start" onClick={() => set({ playbook: [...draft.playbook, { topic: "", answer: "" }] })}>Add an answer</button>
            ) : null}
          </fieldset>
          {canManage ? (
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <button type="submit" className="sb-btn-primary min-h-11" disabled={busy}>{busy ? "Saving…" : "Save rules"}</button>
              {isOwner && view.configured && !view.approved ? (
                <button type="button" className="sb-btn-secondary min-h-11" disabled={busy || hasUnsavedChanges} onClick={() => void approve()}>Approve these rules</button>
              ) : null}
              {isOwner && view.configured && !view.approved && hasUnsavedChanges ? (
                <p className="w-full text-[var(--text-secondary)]">Save your changes before approving the rules.</p>
              ) : null}
            </div>
          ) : (
            <p className="text-[var(--text-secondary)] sm:col-span-2">You have read-only access. An owner or member can change the rules.</p>
          )}
        </form>
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message}</p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
