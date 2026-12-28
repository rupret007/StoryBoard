"use client";

import { useEffect, useRef, useState } from "react";
import { BookingCalendarCheck } from "./booking-calendar";
import { bandWeekdays, bookingMonths, bookingRequestPitch, reviseBookingRequest, type BookingPlan, type BookingRequest } from "@storyboard/shared";

type Pitch = { subject: string; body: string };

export function BookingRequestEditor({ plan, bandName, original, close, artistId, onDenied, duderPage = false }: {
  duderPage?: boolean;
  artistId: string; onDenied: () => void;
  plan: BookingPlan; bandName: string; original: string; close: () => void;
}) {
  const render = (input: BookingRequest) => bookingRequestPitch(input, bandName, plan.today, plan.signOff);
  const [calendar, setCalendar] = useState(plan.calendar);
  const [request, setRequest] = useState(plan.request);
  const [fields, setFields] = useState(plan.request);
  const [editing, setEditing] = useState(() => !render(plan.request).body);
  const [edits, setEdits] = useState<Partial<Pitch>>({});
  const [previous, setPrevious] = useState<Pitch[]>([]);
  const [message, setMessage] = useState("");
  const [clarify, setClarify] = useState("");
  const [lastChange, setLastChange] = useState<{ request: BookingRequest; edits: Partial<Pitch>; message: string } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const revision = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirmClose) keep.current?.focus();
    else heading.current?.focus();
  }, [editing, confirmClose]);
  const draft = render(request);
  const preview = render(fields);
  const hasEdits = edits.body !== undefined || edits.subject !== undefined;
  const change = (patch: Partial<BookingRequest>) => setFields({ ...fields, ...patch });
  const text = { subject: edits.subject ?? draft.subject ?? "", body: edits.body ?? draft.body ?? "" };

  function revise() {
    const next = reviseBookingRequest(request, message);
    const revised = next && render(next);
    if (!next || !revised?.body) {
      setClarify((revised?.question ?? "Try one change, like “Just Saturdays”, “April 2028” or “Let’s headline”.") + " I kept your draft as it was.");
      return;
    }
    if (revised.subject === draft.subject && revised.body === draft.body) {
      setClarify("That’s already in the plan. I kept your wording.");
      return;
    }
    if (hasEdits) setPrevious(history => [text, ...history]);
    revision.current?.focus();
    setLastChange({ request, edits, message: message.trim() });
    setEdits({});
    setRequest(next);
    setMessage("");
    setClarify("");
  }

  const closeControl = confirmClose ? <div className="flex flex-wrap items-center gap-2">
      <p className="w-full">Discard this private plan and its edits?</p>
      <button type="button" ref={keep} className="sb-btn-secondary" onClick={() => setConfirmClose(false)}>Keep editing</button>
      <button type="button" className="sb-btn-ghost" onClick={close}>Discard plan</button>
    </div> : <button type="button" className="sb-btn-ghost" onClick={() => setConfirmClose(true)}>Close plan</button>;

  const fieldLabel = duderPage ? "block text-sm font-medium" : "sb-label";
  const originalRequest = original && !(editing && plan.request.limited) && <details>
    <summary className="min-h-11 cursor-pointer content-center text-[var(--accent)]">Your original request</summary>
    <p className="whitespace-pre-wrap">{original}</p>
  </details>;

  return <div className="min-w-0 space-y-3 wrap-anywhere text-sm">
    {duderPage ? (
      <h2 ref={heading} tabIndex={-1} aria-live="polite" className="text-balance text-2xl font-semibold tracking-tight">
        {editing ? preview.question ?? "Review your dates, then preview the pitch." : `${draft.city} pitch for ${request.month} ${request.year}`}
      </h2>
    ) : <>
      <div role="status">
        <h3 ref={heading} tabIndex={-1} className="font-semibold">Book a show · {bandName}</h3>
        <p className="text-[var(--text-secondary)]">Private draft on this page. Nothing booked or sent.</p>
      </div>
      {originalRequest}
    </>}
    {editing ? <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (!preview.body) return;
      if (hasEdits) setPrevious(history => [text, ...history]);
      setLastChange(null);
      setMessage("");
      setClarify("");
      setRequest(fields);
      setEdits({});
      setEditing(false);
    }}>
      <label className="block"><span className={fieldLabel}>Destination city</span>
        <input className="sb-input mt-1" value={fields.city} onChange={event => change({ city: event.target.value })} maxLength={80} />
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="col-span-2 min-w-0"><span className={fieldLabel}>Month</span>
          <select className="sb-select mt-1" value={fields.month} onChange={event => change({ month: event.target.value })}>
            <option value="">Choose month</option>
            {bookingMonths.map(month => <option key={month}>{month}</option>)}
          </select>
        </label>
        <label className="min-w-0"><span className={fieldLabel}>Year</span>
          <input inputMode="numeric" className="sb-input mt-1" value={fields.year} maxLength={4}
            onChange={event => change({ year: event.target.value })} />
        </label>
      </div>
      <label className="block"><span className={fieldLabel}>What do you want to play?</span>
        <select className="sb-select mt-1" value={fields.slot}
          onChange={event => change({ slot: event.target.value as BookingRequest["slot"] })}>
          <option value="">Choose a slot</option><option value="opening">Opening slot</option><option value="headline">Headline show</option>
        </select>
      </label>
      <fieldset>
        <legend className={fieldLabel}>Preferred nights</legend>
        <div className="mt-1 grid grid-cols-[repeat(auto-fit,minmax(min(4.5rem,100%),1fr))] gap-1">
          {bandWeekdays.map((day, index) => <button key={day} type="button" aria-pressed={fields.days.includes(index)}
            className="sb-btn-secondary min-w-11 gap-1! px-1! whitespace-nowrap aria-pressed:border-[var(--accent)]! aria-pressed:text-[var(--accent)]!"
            aria-label={day} onClick={() => change({ days: fields.days.includes(index)
              ? fields.days.filter(value => value !== index) : [...fields.days, index] })}>
            {fields.days.includes(index) && <span aria-hidden>✓</span>}{day.slice(0, 3)}
          </button>)}
        </div>
      </fieldset>
      {plan.request.limited && <div className="space-y-1">
        <p className="whitespace-pre-wrap">{original}</p>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-5 shrink-0" checked={!fields.limited} onChange={event => change({ limited: !event.target.checked })} />
          Use the selected nights across the whole month instead
        </label>
      </div>}
      {!duderPage && <p role="status">{preview.question ?? "Check any other limits in your request before using the draft."}</p>}
      {hasEdits && <p>Your current edits will appear under Previous draft.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="sb-btn-primary" disabled={!preview.body}>Preview pitch</button>
        {draft.body ? <button type="button" className="sb-btn-secondary" onClick={() => setEditing(false)}>Cancel</button> : closeControl}
      </div>
    </form> : <>
      {draft.dates && <BookingCalendarCheck duderPage={duderPage} key={JSON.stringify(request)} artistId={artistId} request={request}
        city={draft.city} dates={draft.dates} calendar={calendar} setCalendar={setCalendar} edited={hasEdits} onDenied={onDenied} />}
      {lastChange && <div className="space-y-2">
        <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-[var(--surface-3)] px-3 py-2">{lastChange.message}</p>
        <div className="flex flex-wrap items-center gap-x-2">
          <p role="status" className="min-w-0 flex-[1_1_12rem]">Updated the {request.slot} pitch for {request.city} · {request.month} {request.year} · {request.days.map(day => bandWeekdays[day]).join(" or ")}.
            {Object.keys(lastChange.edits).length > 0 && " Your wording is in Previous draft."}</p>
          <button type="button" className="sb-btn-ghost min-h-11" onClick={() => {
            if (hasEdits) setPrevious(history => [text, ...history]);
            revision.current?.focus();
            setRequest(lastChange.request);
            setEdits(lastChange.edits);
            setLastChange(null);
            setClarify("");
          }}>Undo change</button>
        </div>
      </div>}
      <form className="space-y-2" onSubmit={event => { event.preventDefault(); revise(); }}>
        <label className="block">
          <span className="font-medium">Change this plan</span>
          <input ref={revision} type="text" className="sb-input mt-1 min-h-11" value={message} maxLength={400}
            placeholder={lastChange ? "Try a month or a different slot" : "Actually, Saturdays only"} onChange={event => { setMessage(event.target.value); setClarify(""); }} />
        </label>
        {clarify && <p role="status">{clarify}</p>}
        {message.trim() && <button type="submit" className="sb-btn-primary min-h-11 w-full">Update draft</button>}
      </form>
      <button type="button" className="sb-btn-secondary w-full whitespace-normal" onClick={() => {
        setFields(request);
        setEditing(true);
      }}>Edit city, dates or slot</button>
      {duderPage && <p className="text-[var(--text-secondary)]">This draft stays on this page. You decide whether to send it.</p>}
      <label className="block"><span className={fieldLabel}>Subject</span>
        <textarea className="sb-input mt-1" rows={2} value={text.subject} onChange={event => setEdits({ ...edits, subject: event.target.value })} />
      </label>
      <label className="block"><span className={fieldLabel}>Pitch draft</span>
        <textarea className="sb-input mt-1" rows={9} value={text.body} onChange={event => setEdits({ ...edits, body: event.target.value })} />
      </label>
      {previous.length > 0 && <details>
        <summary className="min-h-11 cursor-pointer content-center text-[var(--accent)]">Previous {previous.length === 1 ? "draft" : "drafts (" + previous.length + ")"}</summary>
        {previous.map((item, i) => <div key={previous.length - i} className="mb-3 border-t border-[var(--border)] pt-2">
          <p className="font-semibold">{item.subject}</p>
          <p className="whitespace-pre-wrap">{item.body}</p>
        </div>)}
      </details>}
      <p className="text-[var(--text-secondary)]">{duderPage
        ? "Check who handles booking and whether someone can introduce you. Get permission before announcing a show."
        : "Still to check · Introductions and the right booking contact. Get permission before announcing a show."}</p>
    </>}
    {duderPage && originalRequest}
    {(!editing || draft.body) && closeControl}
  </div>;
}
