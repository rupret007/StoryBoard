"use client";

import { useEffect, useState, type FormEvent } from "react";
import { SurfaceCard } from "@storyboard/ui";
import { BAND_RULE_LIMIT, bandPreferencesSchema, bandWeekdays, writingVoices, type BandPreferences } from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";

type Rule = { id: string; text: string; enabled: boolean };
type Data = { preferences: BandPreferences; memoryRules: Rule[]; canEdit: boolean };
type Status = "idle" | "saving" | "saved" | "error";
const secondary = "sb-btn-secondary min-h-11 min-w-11";
const label = "sb-label block space-y-1";
const split = (value: string) => value.split(",").map(s => s.trim()).filter(Boolean);

export function BandVoiceMemoryCard({ artistId, isOwner }: { artistId: string; isOwner: boolean }) {
  const [data, setData] = useState<Data>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    scopedApiFetch(artistId)<Data>("/band-preferences").then(result => {
      if (current) setData(result);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [artistId, attempt]);

  return <SurfaceCard>
    <section id="band-voice" className="min-w-0 scroll-mt-24 space-y-5 text-sm [overflow-wrap:anywhere]" aria-labelledby="voice-heading">
      <h2 id="voice-heading" className="text-lg font-semibold">Band voice &amp; memory</h2>
      {data ? <Editor data={data} artistId={artistId} editable={isOwner && data.canEdit} /> :
        failed ? <div role="alert">Could not load your band settings. <button className={secondary} onClick={() => {
          setFailed(false); setAttempt(value => value + 1);
        }}>Retry</button></div> : <p role="status">Loading band settings…</p>}
    </section>
  </SurfaceCard>;
}

function Editor({ data, artistId, editable }: { data: Data; artistId: string; editable: boolean }) {
  const api = scopedApiFetch(artistId);
  const p = data.preferences;
  const [noDashes, setNoDashes] = useState(p.noDashes);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");
  const [rules, setRules] = useState(data.memoryRules);
  const [editing, setEditing] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [blackouts, setBlackouts] = useState<string[]>(p.blackoutDays);
  const [newDate, setNewDate] = useState("");
  const blackoutDates = blackouts.filter(value => value.includes("-"));
  const toggleBlackout = (value: string) => {
    setBlackouts(previous => previous.includes(value) ? previous.filter(item => item !== value) : [...previous, value]);
    setStatus("idle");
  };

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const value = (name: string) => String(values.get(name) ?? "");
    const parsed = bandPreferencesSchema.safeParse({
      ...Object.fromEntries(values), noDashes, minimumPay: Number(value("minimumPay")),
      blackoutDays: blackouts, targetCities: split(value("targetCities")), targetGenres: split(value("targetGenres"))
    });
    if (!parsed.success) {
      setError("Check your entries. Use up to 60 blackout days and dates, and up to 20 cities or genres of 60 characters each.");
      setStatus("error");
      return;
    }
    setStatus("saving");
    try {
      await api("/band-preferences", { method: "PUT", json: parsed.data });
      setStatus("saved");
    } catch {
      setError("Could not save preferences. Your changes are still here.");
      setStatus("error");
    }
  }

  async function change(method: "POST" | "PATCH" | "DELETE", id: string, patch?: Partial<Rule>) {
    setBusy(true);
    setRetry(null);
    try {
      const result = await api<Rule>(id ? `/band-memory/${encodeURIComponent(id)}` : "/band-memory", { method, json: patch });
      setRules(previous => method === "POST" ? [...previous, result] : method === "DELETE" ?
        previous.filter(rule => rule.id !== id) : previous.map(rule => rule.id === id ? { ...rule, ...patch } : rule));
      if (patch?.text || method === "DELETE") { setText(""); setEditing(""); }
    } catch {
      setRetry(() => () => void change(method, id, patch));
    } finally { setBusy(false); }
  }

  return <>
    {!editable && <p>Only the band owner can change these.</p>}
    <form onSubmit={save} onChange={() => setStatus("idle")}>
      <fieldset disabled={!editable || status === "saving"} className="min-w-0 space-y-4">
        <label className={label}>Writing voice
          <select name="writingVoice" className="sb-select min-h-11" defaultValue={p.writingVoice}>
            {writingVoices.map(v => <option key={v} value={v}>{v.charAt(0).toUpperCase() + v.slice(1)}</option>)}
          </select>
        </label>
        <h3 className="font-semibold">Writing rules</h3>
        <button type="button" role="switch" aria-checked={noDashes} aria-label="No dashes or em dashes" className={secondary} onClick={() => {
          setNoDashes(!noDashes); setStatus("idle");
        }}>No dashes or em dashes <strong>{noDashes ? "On" : "Off"}</strong></button>
        <label className={label}>Things to avoid<input className="sb-input min-h-11" name="thingsToAvoid" maxLength={280} defaultValue={p.thingsToAvoid} /></label>
        <label className={label}>Default sign-off<input className="sb-input min-h-11" name="defaultSignOff" maxLength={60} placeholder="Thanks," defaultValue={p.defaultSignOff} /></label>
        <h3 className="font-semibold">Booking preferences</h3>
        <label className={label}>Minimum pay in dollars<input className="sb-input min-h-11" name="minimumPay" type="number" min={0} max={1000000} defaultValue={p.minimumPay} /></label>
        <div role="group" aria-labelledby="blackout-label" className="min-w-0 space-y-2">
          <p id="blackout-label" className="sb-label">Blackout days</p>
          <p className="text-[var(--text-secondary)]">Tap the nights your band does not play.</p>
          <div className="flex flex-wrap gap-2">
            {bandWeekdays.map((day, index) => {
              const on = blackouts.includes(String(index));
              return <button key={day} type="button" aria-pressed={on} aria-label={day}
                className={(on ? "sb-btn-primary" : "sb-btn-secondary") + " min-h-11 min-w-11 px-3"}
                onClick={() => toggleBlackout(String(index))}>{day.slice(0, 3)}{on ? " ✓" : ""}</button>;
            })}
          </div>
          {blackoutDates.length > 0 && <ul className="space-y-2" aria-label="Blackout dates">
            {blackoutDates.map(date => <li key={date} className="flex flex-wrap items-center gap-2">
              <span>{date}</span>
              <button type="button" className={secondary} aria-label={"Remove blackout date " + date} onClick={() => toggleBlackout(date)}>Remove</button>
            </li>)}
          </ul>}
          <div className="flex flex-wrap items-end gap-2">
            <label className={label + " min-w-0 flex-1"}>Add a blackout date
              <input className="sb-input min-h-11" type="date" value={newDate} onChange={event => setNewDate(event.target.value)} />
            </label>
            <button type="button" className={secondary} disabled={!newDate || blackouts.includes(newDate)} onClick={() => {
              if (newDate && !blackouts.includes(newDate)) toggleBlackout(newDate);
              setNewDate("");
            }}>Add date</button>
          </div>
        </div>
        <p className="text-[var(--text-secondary)]">Separate cities or genres with commas.</p>
        {(["targetCities", "targetGenres"] as const).map(key =>
          <label key={key} className={label}>{{ targetCities: "Target cities", targetGenres: "Target genres" }[key]}
            <input className="sb-input min-h-11" name={key} defaultValue={p[key].join(", ")} />
          </label>)}
        {editable && <button className="sb-btn-primary min-h-11" type="submit">{status === "saving" ? "Saving…" : status === "error" ? "Retry" : "Save preferences"}</button>}
      </fieldset>
      {status === "saved" && <p role="status">Saved</p>}
      {status === "error" && <p role="alert">{error}</p>}
    </form>
    <h3 className="font-semibold">Band memory rules</h3>
    {!rules.length && <p>No rules yet.</p>}
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      {rules.map(rule => <div key={rule.id} className="space-y-2 border-t border-[var(--border)] pt-3">
        <p>{rule.text}</p>
        {editable ? <div className="flex flex-wrap gap-2">
          <button className={secondary} onClick={() => { setEditing(rule.id); setText(rule.text); setRetry(null); }}>Edit</button>
          <button className={secondary} role="switch" aria-checked={rule.enabled} aria-label={"Rule is " + (rule.enabled ? "on: " : "off: ") + rule.text} onClick={() => void change("PATCH", rule.id, { enabled: !rule.enabled })}>{rule.enabled ? "On" : "Off"}</button>
          <button className={secondary} onClick={() => void change("DELETE", rule.id)}>Delete</button>
        </div> : <p>{rule.enabled ? "On" : "Off"}</p>}
      </div>)}
      {editable && (editing || rules.length < BAND_RULE_LIMIT) && <form className="space-y-2" onSubmit={event => {
        event.preventDefault(); void change(editing ? "PATCH" : "POST", editing, { text: text.trim() });
      }}>
        <label className={label}>{editing ? "Edit rule" : "New rule"}
          <input className="sb-input min-h-11" required minLength={3} maxLength={280} value={text} onChange={e => { setText(e.target.value); setRetry(null); }} />
        </label>
        <button className="sb-btn-primary min-h-11" disabled={text.trim().length < 3}>{editing ? "Save rule" : "Add rule"}</button>
        {editing && <button type="button" className={secondary} onClick={() => { setEditing(""); setText(""); setRetry(null); }}>Cancel</button>}
      </form>}
      {busy && <p role="status">Saving…</p>}
      {retry && <p role="alert">Could not update this rule. <button className={secondary} onClick={retry}>Retry</button></p>}
    </fieldset>
  </>;
}
