"use client";

import { useEffect, useRef, useState } from "react";
import { bandWeekdays, bookingMonths, bookingRequestPitch, type BookingPlan, type BookingRequest } from "@storyboard/shared";

type Pitch = { subject: string; body: string };

export function BookingRequestEditor({ plan, bandName, original, close }: {
  plan: BookingPlan; bandName: string; original: string; close: () => void;
}) {
  const render = (input: BookingRequest) => bookingRequestPitch(input, bandName, plan.today, plan.signOff);
  const [request, setRequest] = useState(plan.request);
  const [fields, setFields] = useState(plan.request);
  const [editing, setEditing] = useState(() => !render(plan.request).body);
  const [edits, setEdits] = useState<Partial<Pitch>>({});
  const [previous, setPrevious] = useState<Pitch[]>([]);
  const [confirmClose, setConfirmClose] = useState(false);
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

  const closeControl = confirmClose ? <div className="flex flex-wrap items-center gap-2">
      <p className="w-full">Discard this private plan and its edits?</p>
      <button type="button" ref={keep} className="sb-btn-secondary" onClick={() => setConfirmClose(false)}>Keep editing</button>
      <button type="button" className="sb-btn-ghost" onClick={close}>Discard plan</button>
    </div> : <button type="button" className="sb-btn-ghost" onClick={() => setConfirmClose(true)}>Close plan</button>;

  return <div className="min-w-0 space-y-3 wrap-anywhere text-sm">
    <div role="status">
      <h3 ref={heading} tabIndex={-1} className="font-semibold">Book a show · {bandName}</h3>
      <p className="text-[var(--text-secondary)]">Private draft on this page. Nothing booked or sent.</p>
    </div>
    {original && !(editing && plan.request.limited) && <details>
      <summary className="min-h-11 cursor-pointer content-center text-[var(--accent)]">Your original request</summary>
      <p className="whitespace-pre-wrap">{original}</p>
    </details>}
    {editing ? <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (!preview.body) return;
      if (hasEdits) setPrevious(history => [text, ...history]);
      setRequest(fields);
      setEdits({});
      setEditing(false);
    }}>
      <label className="block"><span className="sb-label">Destination city</span>
        <input className="sb-input mt-1" value={fields.city} onChange={event => change({ city: event.target.value })} maxLength={80} />
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="col-span-2 min-w-0"><span className="sb-label">Month</span>
          <select className="sb-select mt-1" value={fields.month} onChange={event => change({ month: event.target.value })}>
            <option value="">Choose month</option>
            {bookingMonths.map(month => <option key={month}>{month}</option>)}
          </select>
        </label>
        <label className="min-w-0"><span className="sb-label">Year</span>
          <input inputMode="numeric" className="sb-input mt-1" value={fields.year} maxLength={4}
            onChange={event => change({ year: event.target.value })} />
        </label>
      </div>
      <label className="block"><span className="sb-label">What do you want to play?</span>
        <select className="sb-select mt-1" value={fields.slot}
          onChange={event => change({ slot: event.target.value as BookingRequest["slot"] })}>
          <option value="">Choose a slot</option><option value="opening">Opening slot</option><option value="headline">Headline show</option>
        </select>
      </label>
      <fieldset>
        <legend className="sb-label">Preferred nights</legend>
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
      <p role="status">{preview.question ?? "Check any other limits in your request before using the draft."}</p>
      {hasEdits && <p>Your current edits will appear under Previous draft.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="sb-btn-primary" disabled={!preview.body}>Preview pitch</button>
        {draft.body ? <button type="button" className="sb-btn-secondary" onClick={() => setEditing(false)}>Cancel</button> : closeControl}
      </div>
    </form> : <>
      <button type="button" className="sb-btn-secondary w-full whitespace-normal" onClick={() => {
        setFields(request);
        setEditing(true);
      }}>Edit city, dates or slot</button>
      <label className="block"><span className="sb-label">Subject</span>
        <textarea className="sb-input mt-1" rows={2} value={text.subject} onChange={event => setEdits({ ...edits, subject: event.target.value })} />
      </label>
      <label className="block"><span className="sb-label">Pitch draft</span>
        <textarea className="sb-input mt-1" rows={9} value={text.body} onChange={event => setEdits({ ...edits, body: event.target.value })} />
      </label>
      {previous.length > 0 && <details>
        <summary className="min-h-11 cursor-pointer content-center text-[var(--accent)]">Previous {previous.length === 1 ? "draft" : "drafts (" + previous.length + ")"}</summary>
        {previous.map((item, i) => <div key={previous.length - i} className="mb-3 border-t border-[var(--border)] pt-2">
          <p className="font-semibold">{item.subject}</p>
          <p className="whitespace-pre-wrap">{item.body}</p>
        </div>)}
      </details>}
      <p className="text-[var(--text-secondary)]">Still to check · Calendar conflicts, introductions and the right booking contact. Get permission before announcing a show.</p>
    </>}
    {(!editing || draft.body) && closeControl}
  </div>;
}
