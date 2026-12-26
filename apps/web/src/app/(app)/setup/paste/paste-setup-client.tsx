"use client";

import {
  clockLabel, instantToDateTimeLocal, nextUpcomingDay, operatorActionErrorMessage, PASTE_MAX_CHARS, PASTE_MAX_SHOWS, PASTE_WHICH_PLACE, savedFactText, setupShowRecord,
  type PastedFactKey, type SetupImportCounts, type SetupImportCurrent, type SetupImportResult
} from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";
import { safeTimeZone } from "@/lib/band-local-time";
import {
  countsText, factState, hasTown, linkedVenue, planReview, reviewPaste, showFromLine, showNotes, showPlace, showTitle, venueText,
  type FactRow, type PasteReview, type PersonRow, type ReviewKind, type ShowRow, type VenueRow
} from "@/lib/paste-review";

const FACT_LABELS: Record<PastedFactKey, string> = {
  bookingPitch: "Bio", homeCity: "Home town", homeRegion: "Home state or region", genres: "Genres",
  typicalDraw: "Usual crowd at home", setLengthMinutes: "Set length in minutes", targetCapacity: "Room size that suits you",
  pressKitUrl: "Press kit link", liveVideoUrl: "Live video link"
};
const ZONES: [string, string][] = [
  ["America/Chicago", "Central"], ["America/New_York", "Eastern"], ["America/Denver", "Mountain"],
  ["America/Los_Angeles", "Pacific"], ["America/Phoenix", "Arizona"], ["UTC", "UTC"]
];
const FIRST_UNUSED = 8;
const dayLabel = (day: string) => new Intl.DateTimeFormat("en-US", {
  weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC"
}).format(new Date(`${day}T00:00:00Z`));
const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(`${day}T00:00:00Z`));
const todayIn = (timezone: string) => {
  const local = instantToDateTimeLocal(new Date(), timezone);
  return (local.ok ? local.value : new Date().toISOString()).slice(0, 10);
};
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function PasteSetupClient({ artistId, bandName, saved }: { artistId: string; bandName: string; saved: SetupImportCurrent }) {
  const [current, setCurrent] = useState(saved);
  const [timezone, setTimezone] = useState(() => safeTimeZone(saved.timezone));
  const [text, setText] = useState("");
  const [step, setStep] = useState<"paste" | "check" | "saved">("paste");
  const [review, setReview] = useState<PasteReview | null>(null);
  const [readText, setReadText] = useState("");
  const [open, setOpen] = useState<string[]>([]);
  const [allUnused, setAllUnused] = useState(false);
  const [fillTime, setFillTime] = useState("");
  const [busy, setBusy] = useState(false);
  /** The last save may or may not have arrived. Only the same facts may be sent until we know. */
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ saved: SetupImportCounts; already: number; undated: number } | null>(null);
  const sending = useRef(false);
  /** One key per set of facts, so a retry or a second tap can only save them once. */
  const attempt = useRef<{ facts: string; key: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const arrived = useRef("paste");

  useEffect(() => {
    if (arrived.current === step) return;
    arrived.current = step;
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: "start" });
  }, [step]);

  function read() {
    setError("");
    if (!text.trim()) { setError("Paste some text first."); return; }
    if (text.length > PASTE_MAX_CHARS) {
      setError(`This is ${text.length.toLocaleString("en-US")} characters. Paste up to ${PASTE_MAX_CHARS.toLocaleString("en-US")} at a time.`);
      return;
    }
    // Going back to look at the same text keeps the corrections already made.
    if (!review || readText !== text) {
      setReview(reviewPaste(text, { today: todayIn(timezone), bandName, current }));
      setReadText(text);
      setOpen([]);
      setAllUnused(false);
    }
    setStep("check");
  }

  const update = (change: (before: PasteReview) => PasteReview) => {
    setError("");
    setReview((before) => before && change(before));
  };
  const patch = <Row extends { id: string }>(kind: ReviewKind, id: string, change: Partial<Row>) =>
    update((before) => ({ ...before, [kind]: (before[kind] as unknown as Row[]).map((row) => row.id === id ? { ...row, ...change } : row) }));
  const toggle = (id: string) => setOpen((before) => before.includes(id) ? before.filter((other) => other !== id) : [...before, id]);
  const removal = (kind: ReviewKind, id: string) => ({
    onRemove: () => { setOpen((before) => before.filter((other) => other !== id)); patch(kind, id, { id, on: false }); },
    onRestore: () => patch(kind, id, { id, on: true })
  });

  async function reload() {
    try {
      setCurrent(await scopedApiFetch(artistId)<SetupImportCurrent>("/setup-import", { cache: "no-store" }));
      return true;
    } catch {
      return false;
    }
  }

  async function save() {
    if (!review || sending.current) return;
    const plan = planReview(review, current, timezone);
    const broken = Object.keys(plan.problems);
    if (broken.length) {
      setOpen((before) => [...new Set([...before, ...broken])]);
      setError(`${plural(broken.length, "fact needs", "facts need")} fixing first. Look for the red text above.`);
      return;
    }
    if (!plan.total) return;
    if (plan.input.shows.length > PASTE_MAX_SHOWS) { setError(`Only ${PASTE_MAX_SHOWS} shows fit at once. Remove some, save, then paste the rest.`); return; }
    const facts = JSON.stringify(plan.input);
    if (attempt.current?.facts !== facts) attempt.current = { facts, key: crypto.randomUUID() };
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const done = await scopedApiFetch(artistId)<SetupImportResult>("/setup-import", {
        method: "POST", json: { ...plan.input, requestKey: attempt.current.key }
      });
      setResult({
        saved: { ...done.saved, profile: done.saved.profile ? plan.counts.profile : 0 },
        already: done.already.people + done.already.venues + done.already.shows,
        undated: plan.input.shows.filter((show) => !show.day || !show.time).length
      });
      setUnknown(false);
      setStep("saved");
      setText("");
      setReadText("");
      setReview(null);
      attempt.current = null;
    } catch (cause) {
      // No answer, or an answer from something in between, does not say whether the facts were saved.
      // After that, a sign-in or "slow down" answer still does not. A refusal of the same facts does.
      const status = cause instanceof ApiHttpError ? cause.status : 0;
      const answered = unknown ? status === 400 || status === 409 : status >= 400 && status < 500;
      setUnknown(!answered);
      if (!answered) {
        const reason = status >= 400 && status < 500 ? `${operatorActionErrorMessage(cause, "")} ` : "";
        setError(`${reason}We could not tell whether this was saved. Tap “Save again” to finish. Nothing is saved twice.`.trim());
      } else if (status === 409) {
        const fresh = await reload();
        setError(fresh
          ? "Someone changed your band details while you were checking. Nothing was saved. We updated this list. Check it again, then save."
          : "Someone changed your band details while you were checking. Nothing was saved. Refresh this page and paste again.");
      } else {
        setError(operatorActionErrorMessage(cause, "This was not saved. Try again."));
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const headingProps = { ref: heading, tabIndex: -1, className: "scroll-mt-20 text-lg font-semibold text-[var(--text-primary)] outline-none" };
  const errorText = error ? <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p> : null;

  if (step === "saved" && result) {
    const nothing = !countsText(result.saved);
    return (
      <SurfaceCard>
        <h2 {...headingProps}>{nothing ? "Everything was already saved" : `Saved ${countsText(result.saved)}`}</h2>
        {result.already && !nothing ? <p className="mt-2 text-sm text-[var(--text-secondary)]">{plural(result.already, "other was", "others were")} already in your band.</p> : null}
        {result.saved.shows ? <p className="mt-2 text-sm text-[var(--text-secondary)]">Your shows are drafts. Nothing was posted or sent.</p> : null}
        {result.undated ? <p className="mt-2 text-sm text-[var(--text-secondary)]">{plural(result.undated, "show still needs", "shows still need")} a date or a start time. Add it on the show.</p> : null}
        <div className="mt-4 flex flex-wrap gap-3">
          {result.saved.shows ? <Link className="sb-btn-primary" href="/operations?tab=events#upcoming-shows">See your shows</Link> : null}
          {result.saved.profile || result.saved.people ? <Link className="sb-btn-secondary" href="/band">See your band profile</Link> : null}
          {result.saved.venues ? <Link className="sb-btn-secondary" href="/venues">See your venues</Link> : null}
          <button type="button" className="sb-btn-ghost" onClick={() => { void reload(); setResult(null); setStep("paste"); }}>Paste something else</button>
        </div>
      </SurfaceCard>
    );
  }

  if (step === "paste" || !review) {
    return (
      <SurfaceCard>
        <h2 {...headingProps}><label htmlFor="paste-text">Your bio, your show list, or both</label></h2>
        <p id="paste-help" className="mt-1 text-sm text-[var(--text-secondary)]">
          Copy it from anywhere: your website, a document or a message. We look for facts in the text. We do not open web addresses, and nothing is saved yet.
        </p>
        <textarea id="paste-text" aria-describedby="paste-help" className="sb-input mt-3" rows={10} value={text}
          placeholder={"Sat, Mar 13, 2027 - Example Hall, Tulsa, OK - 8pm"}
          onChange={(event) => { setText(event.target.value); setError(""); }} />
        {errorText}
        <button type="button" className="sb-btn-primary mt-3" onClick={read}>Find the facts</button>
      </SurfaceCard>
    );
  }

  const plan = planReview(review, current, timezone);
  const row = (kind: ReviewKind, id: string) => ({
    id, open: open.includes(id), problem: plan.problems[id], onToggle: () => toggle(id), ...removal(kind, id)
  });
  const found = review.facts.length + review.people.length + review.venues.length + review.shows.length;
  const locked = busy || unknown;
  const active = review.shows.filter((show) => show.on && !plan.already.has(show.id));
  const yearless = active.filter((show) => !show.day && show.monthDay && nextUpcomingDay(show.monthDay, todayIn(timezone)));
  const timeless = active.filter((show) => !show.time);
  const daysOnly = timeless.filter((show) => show.day);
  const has = (rows: ShowRow[]) => (show: ShowRow) => rows.some((row) => row.id === show.id);
  const unused = allUnused ? review.unused : review.unused.slice(0, FIRST_UNUSED);

  return (
    <div className="space-y-6">
      <SurfaceCard>
        <h2 {...headingProps}>{found ? "Check what we found" : "We found no facts in this text"}</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          {found
            ? <>We found {countsText({ profile: review.facts.length, people: review.people.length, venues: review.venues.length, shows: review.shows.length })}. <strong className="font-semibold text-[var(--text-primary)]">Nothing is saved yet.</strong> Fix or remove anything that is wrong, then save at the bottom.</>
            : "Try one show per line, with the date, the venue and the town. Nothing was saved."}
        </p>
        <button type="button" className="sb-btn-secondary mt-3" disabled={locked} onClick={() => { setError(""); setStep("paste"); }}>Back to the text</button>
      </SurfaceCard>

      <fieldset disabled={locked} className="min-w-0 space-y-6">
        {review.facts.length ? (
          <Section title="About the band">
            {review.facts.map((fact) => <FactItem key={fact.id} fact={fact} current={current} row={row("facts", fact.id)}
              onChange={(value) => patch<FactRow>("facts", fact.id, { value, flag: null })} />)}
          </Section>
        ) : null}

        {review.people.length ? (
          <Section title="People in the band">
            {review.people.map((person) => {
              const change = (next: Partial<PersonRow>) => patch<PersonRow>("people", person.id, { ...next, flag: null });
              return (
                <Item key={person.id} {...row("people", person.id)} on={person.on} name={person.name || "Person"} detail={person.instruments}
                  already={plan.already.has(person.id) ? "Already in your band." : null} flags={[person.flag]} source={person.source}>
                  <Field label="Name"><input className="sb-input mt-1.5" maxLength={160} value={person.name} onChange={(event) => change({ name: event.target.value })} /></Field>
                  <Field label="Instruments (comma separated)"><input className="sb-input mt-1.5" value={person.instruments} onChange={(event) => change({ instruments: event.target.value })} /></Field>
                </Item>
              );
            })}
          </Section>
        ) : null}

        {review.venues.length ? (
          <Section title="Venues">
            {review.venues.map((venue) => {
              const change = (next: Partial<VenueRow>) => patch<VenueRow>("venues", venue.id, { ...next, flag: null });
              return (
                <Item key={venue.id} {...row("venues", venue.id)} on={venue.on} name={venue.name || "Venue"} detail={[venue.city, venue.region].filter(Boolean).join(", ")}
                  already={plan.already.has(venue.id) ? "Already in your venues." : null} source={venue.source}
                  flags={[hasTown(venue) ? venue.flag : "No town, so this is not saved as a venue. The name stays on the show. Add the town to save it."]}>
                  <Field label="Name"><input className="sb-input mt-1.5" maxLength={240} value={venue.name} onChange={(event) => change({ name: event.target.value })} /></Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Town"><input className="sb-input mt-1.5" maxLength={120} value={venue.city} onChange={(event) => change({ city: event.target.value })} /></Field>
                    <Field label="State or region"><input className="sb-input mt-1.5" maxLength={120} value={venue.region} onChange={(event) => change({ region: event.target.value })} /></Field>
                  </div>
                </Item>
              );
            })}
          </Section>
        ) : null}

        {review.shows.length ? (
          <Section title="Shows" intro={active.length ? (
            <div className="space-y-4">
              <p className="text-sm text-[var(--text-secondary)]">Shows are saved as drafts. Nothing is posted or sent.</p>
              {yearless.length ? (
                <div>
                  <p className="text-sm text-[var(--text-secondary)]">{plural(yearless.length, "show has", "shows have")} a day but no year.</p>
                  <button type="button" className="sb-btn-secondary mt-2" onClick={() => {
                    const today = todayIn(timezone);
                    update((before) => ({ ...before, shows: before.shows.map((show) => {
                      const day = has(yearless)(show) && show.monthDay ? nextUpcomingDay(show.monthDay, today) : null;
                      const place = show.flags.date?.includes(PASTE_WHICH_PLACE) ? ` ${PASTE_WHICH_PLACE}` : "";
                      return day ? { ...show, day, flags: { ...show.flags, date: `We used the next time this date comes up. Check the year.${place}` } } : show;
                    }) }));
                  }}>Use the next upcoming dates</button>
                </div>
              ) : null}
              {timeless.length ? (
                <div>
                  <p className="text-sm text-[var(--text-secondary)]">
                    {plural(timeless.length, "show has", "shows have")} no start time. {daysOnly.length ? "A show needs a date and a start time to go on your calendar. Until then, we keep the date in its notes." : ""}
                  </p>
                  <div className="mt-2 flex flex-wrap items-end gap-3">
                    <label><span className="sb-label">Start time</span><input type="time" className="sb-input mt-1.5" value={fillTime} onChange={(event) => setFillTime(event.target.value)} /></label>
                    <button type="button" className="sb-btn-secondary" disabled={!fillTime} onClick={() => update((before) => ({
                      ...before, shows: before.shows.map((show) => has(timeless)(show) ? { ...show, time: fillTime, flags: { ...show.flags, time: null } } : show)
                    }))}>Use for {plural(timeless.length, "show", "shows")}</button>
                  </div>
                </div>
              ) : null}
              <label className="block max-w-sm"><span className="sb-label">Show times are in</span>
                <select className="sb-select mt-1.5" value={timezone} onChange={(event) => { setTimezone(event.target.value); setError(""); }}>
                  {ZONES.some(([zone]) => zone === timezone) ? null : <option value={timezone}>{timezone}</option>}
                  {ZONES.map(([zone, label]) => <option key={zone} value={zone}>{label === zone ? zone : `${label} time (${zone})`}</option>)}
                </select>
              </label>
            </div>
          ) : null}>
            {review.shows.map((show) => <ShowItem key={show.id} show={show} review={review} timezone={timezone} row={row("shows", show.id)}
              already={plan.already.has(show.id)} onChange={(next) => patch<ShowRow>("shows", show.id, next)} />)}
          </Section>
        ) : null}

        {review.unused.length || review.headings.length ? (
          <Section title="Not used" intro={<p className="text-sm text-[var(--text-secondary)]">These lines are not saved.</p>}>
            {unused.map((item, index) => (
              <li key={index} className="flex flex-wrap items-start justify-between gap-x-3 py-3">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="break-words text-sm text-[var(--text-primary)]">{item.line}</p>
                  <p className="mt-0.5 text-sm text-[var(--text-muted)]">{item.reason}</p>
                </div>
                {item.canBeShow ? <button type="button" className="sb-btn-ghost -mr-3" onClick={() => {
                  const id = `line-${crypto.randomUUID()}`;
                  update((before) => ({ ...before, shows: [...before.shows, showFromLine(item.line, id)], unused: before.unused.filter((other) => other !== item) }));
                  setOpen((before) => [...before, id]);
                }}>Add as a show</button> : null}
              </li>
            ))}
            {unused.length < review.unused.length ? <li className="py-2"><button type="button" className="sb-btn-ghost -ml-3" onClick={() => setAllUnused(true)}>Show all {review.unused.length} lines</button></li> : null}
            {review.headings.length ? <li className="py-3 text-sm text-[var(--text-muted)]">Headings we skipped: {review.headings.join("; ")}</li> : null}
          </Section>
        ) : null}
      </fieldset>

      {found || review.shows.length ? (
        <SurfaceCard>
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">Save to {bandName}</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {plan.total ? `${countsText(plan.counts)}.${plan.counts.shows ? " Shows are saved as drafts. Nothing is posted or sent." : ""}`
              : "There is nothing new to save. Everything here is removed or already in your band."}
          </p>
          {errorText}
          {plan.total || Object.keys(plan.problems).length ? (
            <button type="button" className="sb-btn-primary mt-3 w-full sm:w-auto" disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : unknown ? "Save again" : `Save ${plural(plan.total, "fact", "facts")}`}
            </button>
          ) : null}
        </SurfaceCard>
      ) : null}
    </div>
  );
}

function Section({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <SurfaceCard>
      <h2 className="text-lg font-semibold text-[var(--text-primary)]">{title}</h2>
      {intro ? <div className="mt-2">{intro}</div> : null}
      <ul className="mt-2 divide-y divide-[var(--border)]">{children}</ul>
    </SurfaceCard>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="sb-label">{label}</span>{children}</label>;
}

type RowControls = { id: string; open: boolean; problem: string | undefined; onToggle: () => void; onRemove: () => void; onRestore: () => void };

function Item({ id, on, open, name, kicker, detail, already, flags, problem, off, restore = "Put back", source, note, children, onToggle, onRemove, onRestore }: RowControls & {
  on: boolean; name: string; kicker?: string | undefined; detail?: ReactNode; already?: string | null; flags: (string | null)[];
  /** Why this row starts left out, and what its button says. */
  off?: ReactNode; restore?: string | undefined; source: string; note?: ReactNode; children: ReactNode;
}) {
  const label = kicker ? `${kicker}: ${name.slice(0, 60)}` : name;
  const checks = on && !already ? flags.filter(Boolean) : [];
  return (
    <li className="py-3" data-row={id}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {kicker ? <p className="text-sm text-[var(--text-muted)]">{kicker}</p> : null}
          <p className={`whitespace-pre-line break-words text-sm font-semibold ${on || already ? "text-[var(--text-primary)]" : "text-[var(--text-muted)] line-through"}`}>{name}</p>
          {detail ? <p className="break-words text-sm text-[var(--text-secondary)]">{detail}</p> : null}
          {already ? <p className="text-sm text-[var(--text-muted)]">{already}</p> : null}
          {!on && !already ? <div className="text-sm text-[var(--text-muted)]">{off ?? "Removed. Not saved."}</div> : null}
          {checks.map((flag) => <p key={flag} className="mt-1 text-sm text-[var(--warning)]">{flag}</p>)}
          {on && !already ? note : null}
          {problem ? <p className="mt-1 text-sm text-[var(--danger)]">{problem}</p> : null}
          {source && on && !already && (open || checks.length) ? <p className="mt-1 break-words text-sm text-[var(--text-muted)]">Your text: “{source}”</p> : null}
        </div>
        {already && !open ? null : on ? (
          <div className="-mr-3 -mt-2 flex shrink-0">
            <button type="button" className="sb-btn-ghost" aria-expanded={open} aria-label={`${open ? "Close" : "Edit"} ${label}`} onClick={onToggle}>{open ? "Close" : "Edit"}</button>
            {already ? null : <button type="button" className="sb-btn-ghost min-w-11" aria-label={`Remove ${label}`} title="Remove" onClick={onRemove}><X className="h-4 w-4" aria-hidden /></button>}
          </div>
        ) : <button type="button" className="sb-btn-ghost -mr-3 -mt-2 shrink-0" aria-label={`${restore}: ${label}`} onClick={onRestore}>{restore}</button>}
      </div>
      {on && open ? <div className="mt-3 space-y-3">{children}</div> : null}
    </li>
  );
}

function FactItem({ fact, current, row, onChange }: { fact: FactRow; current: SetupImportCurrent; row: RowControls; onChange: (value: string) => void }) {
  const state = factState(fact, current);
  const before = savedFactText(fact.key, current.profile);
  const label = FACT_LABELS[fact.key];
  return (
    <Item {...row} on={fact.on} kicker={label} name={fact.value || "Blank"} already={state === "saved" ? "Already in your band profile." : null}
      flags={[fact.flag]} source={fact.source} restore={state === "replaces" ? "Use this instead" : undefined}
      off={state === "replaces" ? <p className="whitespace-pre-line break-words">Your band already has: {before}</p> : undefined}
      note={state === "replaces" ? <p className="mt-1 whitespace-pre-line break-words text-sm text-[var(--warning)]">This replaces: {before}</p> : null}>
      <Field label={label}>
        {fact.key === "bookingPitch"
          ? <textarea className="sb-input mt-1.5" rows={8} value={fact.value} onChange={(event) => onChange(event.target.value)} />
          : <input className="sb-input mt-1.5" value={fact.value} onChange={(event) => onChange(event.target.value)} />}
      </Field>
    </Item>
  );
}

function ShowItem({ show, review, timezone, row, already, onChange }: {
  show: ShowRow; review: PasteReview; timezone: string; row: RowControls; already: boolean; onChange: (next: Partial<ShowRow>) => void;
}) {
  const day = validDay(show.day) ? show.day : null;
  const when = [day ? dayLabel(day) : "No date", show.time ? clockLabel(show.time) : "no start time"].join(", ");
  const { venue, saved } = linkedVenue(review, show);
  const place = showPlace(review, show);
  const title = showTitle(review, show);
  const record = setupShowRecord({ day, time: show.time || null, notes: showNotes(show) }, timezone);
  return (
    <Item {...row} on={show.on} name={when} detail={<>{title === place || title === venue?.name.trim() ? null : <>{title}<br /></>}{place || "No venue"}</>}
      already={already ? "Already in your shows." : null} flags={[show.flags.date, show.flags.time, show.flags.venue]} source={show.source}
      off={show.leftOut ? `${show.leftOut} Not saved.` : undefined} restore={show.leftOut ? "Add it anyway" : undefined}
      note={record.ok && record.notes ? <p className="mt-1 whitespace-pre-line break-words text-sm text-[var(--text-secondary)]">Notes: {record.notes}</p> : null}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Date"><input type="date" className="sb-input mt-1.5" value={show.day} onChange={(event) => onChange({ day: event.target.value, flags: { ...show.flags, date: null } })} /></Field>
        <Field label="Start time"><input type="time" className="sb-input mt-1.5" value={show.time} onChange={(event) => onChange({ time: event.target.value, flags: { ...show.flags, time: null } })} /></Field>
      </div>
      <Field label="Title"><input className="sb-input mt-1.5" maxLength={240} placeholder={showTitle(review, { ...show, title: "" })} value={show.title} onChange={(event) => onChange({ title: event.target.value })} /></Field>
      {review.venues.length ? (
        <Field label="Venue">
          <select className="sb-select mt-1.5" value={venue ? show.venue : ""} onChange={(event) => onChange({ venue: event.target.value, flags: { ...show.flags, venue: null } })}>
            <option value="">Not in the list</option>
            {review.venues.filter((item) => item.on || item.id === show.venue).map((item) => <option key={item.id} value={item.id}>{venueText(item) || "Venue"}</option>)}
          </select>
        </Field>
      ) : null}
      {venue ? (saved ? null : <p className="text-sm text-[var(--text-muted)]">This name stays on the show, but it is not saved as a venue.</p>)
        : <Field label="Place"><input className="sb-input mt-1.5" maxLength={240} value={show.place} onChange={(event) => onChange({ place: event.target.value, flags: { ...show.flags, venue: null } })} /></Field>}
      <Field label="Notes"><textarea className="sb-input mt-1.5" rows={3} value={show.notes} onChange={(event) => onChange({ notes: event.target.value })} /></Field>
    </Item>
  );
}
