"use client";

import { SurfaceCard } from "@storyboard/ui";
import {
  bookingReminderLine, bookingTemplateVariables, operatorActionErrorMessage, renderBookingPitch, splitPitchTemplate, starterPitchTemplates,
  templateVariableErrors, type BookingTemplateValues, type PitchTemplateKind
} from "@storyboard/shared";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { DocumentTemplate } from "@/lib/types";

type PitchTemplateInput = { kind: PitchTemplateKind; name: string; bodyTemplate: string };

export function PitchTemplates({ artistId, isOwner, templates, previewValues, firstRun = false }: {
  artistId: string;
  isOwner: boolean;
  templates: DocumentTemplate[] | undefined;
  firstRun?: boolean;
  previewValues: BookingTemplateValues | undefined;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const busy = saving || refreshing;

  async function save(input?: PitchTemplateInput) {
    if (busy || !templates || (input ? !isOwner : templates.length > 0)) return false;
    setSaving(true);
    setStatus("");
    setError("");
    try {
      const apiFetch = scopedApiFetch(artistId);
      if (input) {
        await apiFetch("/document-templates", { method: "POST", json: input });
        setStatus("Pitch template version saved.");
      } else {
        const created = await apiFetch<DocumentTemplate[]>("/document-templates/starter-pitches", { method: "POST", json: {} });
        setStatus(created.length ? "Starter templates added." : "This band already has pitch templates.");
      }
      startRefresh(() => router.refresh());
      return true;
    } catch (caught) {
      setError(operatorActionErrorMessage(caught,
        "Could not check whether the template was saved. Refresh the page and check Pitch templates before trying again."));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <SurfaceCard id="first-pitch-template" className="scroll-mt-20 space-y-3">
      <h2 className="text-lg font-semibold">Pitch templates</h2>
      {templates ? <>
        <p className="text-sm text-[var(--text-secondary)]">
          New campaigns use the latest saved template. Previews use sample details and never send email.
          {!isOwner ? " An owner can save custom versions." : ""}
        </p>
        {!firstRun && !templates.length ? <button type="button" className="sb-btn-secondary" disabled={busy} onClick={() => void save()}>
          Add starter templates
        </button> : null}
        {(firstRun ? starterPitchTemplates.slice(0, 1) : starterPitchTemplates).map((starter) => (
          <PitchTemplateVersions key={starter.kind} starter={starter} defaultOpen={firstRun}
            versions={templates.filter((template) => template.kind === starter.kind)}
            previewValues={previewValues} isOwner={isOwner} busy={busy} save={save} />
        ))}
      </> : (
        <p role="alert" className="text-sm">Pitch templates could not be loaded. <button type="button" className="sb-btn-secondary" onClick={() => router.refresh()}>Retry loading</button></p>
      )}
      {status && !busy ? <p role="status" className="text-sm text-emerald-300">{status}</p> : null}
      {error ? <p role="alert" className="text-sm text-rose-100">{error}</p> : null}
    </SurfaceCard>
  );
}

function PitchTemplateVersions({ starter, versions, previewValues, isOwner, busy, save, defaultOpen }: {
  starter: PitchTemplateInput;
  defaultOpen: boolean;
  versions: DocumentTemplate[];
  previewValues: BookingTemplateValues | undefined;
  isOwner: boolean;
  busy: boolean;
  save: (input: PitchTemplateInput) => Promise<boolean>;
}) {
  const [selection, setSelection] = useState("");
  const [current, ...history] = versions;
  const template = selection ? versions.find((version) => version.id === selection) : current;

  return (
    <details open={defaultOpen || undefined} className="rounded-xl border border-[var(--border)] p-3">
      <summary className="min-h-11 cursor-pointer content-center text-sm font-medium">{starter.name} · {current ? `v${current.version} current` : "No saved versions"}</summary>
      <div className="mt-3 space-y-3">
        {current ? <label className="block">
          <span className="sb-label">{starter.name} version</span>
          <select className="sb-select mt-1.5" value={selection} disabled={busy} onChange={(event) => setSelection(event.target.value)}>
            <option value="">v{current.version} · {current.name} (current)</option>
            {history.map((version) => <option key={version.id} value={version.id}>v{version.version} · {version.name}</option>)}
            {isOwner ? <option value="new">New version from starter</option> : null}
          </select>
        </label> : null}
        {template || isOwner ? <PitchTemplateEditor key={template?.id ?? "new"}
          initial={template ?? starter} kind={starter.kind} isOwner={isOwner}
          editingNew={!template} previewValues={previewValues} busy={busy}
          save={async (input) => {
            const saved = await save(input);
            if (saved) setSelection("");
            return saved;
          }} /> : <p className="text-sm text-[var(--text-muted)]">No template saved for this pitch type yet.</p>}
      </div>
    </details>
  );
}

function PitchTemplateEditor({ initial, kind, isOwner, editingNew, previewValues, busy, save }: {
  initial: { name: string; bodyTemplate: string };
  kind: PitchTemplateKind;
  isOwner: boolean;
  editingNew: boolean;
  previewValues: BookingTemplateValues | undefined;
  busy: boolean;
  save: (input: PitchTemplateInput) => Promise<boolean>;
}) {
  const [name, setName] = useState(initial.name);
  const [pitch, setPitch] = useState(() => splitPitchTemplate(kind, initial.bodyTemplate));
  const [editing, setEditing] = useState(editingNew);
  const { subjectTemplate, bodyTemplate } = pitch;
  const errors = [...new Set([...templateVariableErrors(subjectTemplate), ...templateVariableErrors(bodyTemplate)])];
  const example = kind === "pitch_followup" && previewValues?.openDates
    ? { ...previewValues, openDates: bookingReminderLine(["2027-03-12", "2027-03-13"]) }
    : previewValues;
  const preview = !errors.length && example ? renderBookingPitch(pitch, example, kind) : null;

  return (
    <div className="space-y-3">
      {editing ? <form className="space-y-3" onSubmit={async (event) => {
        event.preventDefault();
        if (!isOwner || busy || errors.length || !name.trim() || !subjectTemplate.trim() || !bodyTemplate.trim()) return;
        if (await save({ kind, name, bodyTemplate: `Subject: ${subjectTemplate}\n\n${bodyTemplate}` })) setEditing(false);
      }}>
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <label className="block"><span className="sb-label">Template name</span><input required maxLength={160} className="sb-input mt-1.5" value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label className="block"><span className="sb-label">Pitch subject</span><input required maxLength={240} className="sb-input mt-1.5" value={subjectTemplate} onChange={(event) => setPitch({ ...pitch, subjectTemplate: event.target.value })} /></label>
          <label className="block"><span className="sb-label">Pitch body</span><textarea required maxLength={12_000} className="sb-input mt-1.5 min-h-40 text-sm" value={bodyTemplate} onChange={(event) => setPitch({ ...pitch, bodyTemplate: event.target.value })} /></label>
          <details className="text-sm text-[var(--text-secondary)]">
            <summary className="min-h-11 cursor-pointer content-center font-medium">What can I put in braces?</summary>
            <p>{bookingTemplateVariables.map((variable) => `{{${variable}}}`).join(", ")}</p>
          </details>
          <button type="submit" className="sb-btn-secondary" disabled={errors.length > 0}>Save template</button>
        </fieldset>
      </form> : isOwner ? <button type="button" className="sb-btn-secondary" disabled={busy} onClick={() => setEditing(true)}>Edit as new version</button> : null}
      {errors.length ? <p role="alert" className="text-sm text-rose-100">{errors.join(" ")}</p> : preview ? (
        <div className="rounded-lg bg-[var(--surface-0)] p-3 text-sm [overflow-wrap:anywhere]">
          <h3 className="sb-label">Draft preview · Sample details</h3>
          <p className="mt-1 font-medium">{preview.subject}</p>
          <p className="mt-2 whitespace-pre-wrap">{preview.body}</p>
        </div>
      ) : <p className="text-sm text-[var(--text-muted)]">Booking profile unavailable. Refresh to preview the template.</p>}
    </div>
  );
}
