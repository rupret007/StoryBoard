import Link from "next/link";
import { SurfaceCard } from "@storyboard/ui";
import type { BookingNextAction, BookingNextActionDecision } from "@storyboard/shared";
import { BOOKING_NEXT_ACTION_LABELS } from "@storyboard/shared";

export type BookingNextActionRow = BookingNextActionDecision & {
  id: string;
  title: string;
  venueName: string | null;
  href: string;
};

export type BookingNextActionsView = {
  items: BookingNextActionRow[];
  needsPerson: BookingNextActionRow[];
  generatedAt: string;
};

const TONES: Record<BookingNextAction, string> = {
  follow_up: "border-sky-400 bg-sky-500/10",
  counter: "border-amber-400 bg-amber-500/10",
  accept: "border-emerald-400 bg-emerald-500/10",
  ask: "border-sky-400 bg-sky-500/10",
  compare: "border-amber-400 bg-amber-500/10",
  hold: "border-violet-400 bg-violet-500/10",
  call: "border-emerald-400 bg-emerald-500/10",
  nurture: "border-slate-500 bg-slate-500/10",
  drop: "border-rose-400 bg-rose-500/10",
  wait: "border-slate-500 bg-slate-500/10"
};

/** One next step per open booking, with the reason. Suggestions only; nothing is sent or called. */
export function BookingNextActionsCard({ view, loadError }: { view: BookingNextActionsView | null; loadError: boolean }) {
  if (loadError || !view) {
    return (
      <SurfaceCard>
        <h2 className="text-lg font-semibold">Next on each booking</h2>
        <p role="alert" className="text-sm text-rose-200">The next-step list could not be loaded. Reload to try again.</p>
      </SurfaceCard>
    );
  }
  const needs = view.needsPerson.length;
  return (
    <SurfaceCard>
      <h2 id="next-on-bookings" className="text-lg font-semibold">Next on each booking</h2>
      <p className="text-sm text-slate-300">
        {needs
          ? `${needs === 1 ? "1 booking needs a person" : `${needs} bookings need a person`}. These are suggestions only. StoryBoard will not send, call, or change a booking.`
          : "No booking needs a person right now. StoryBoard will not send, call, or change a booking."}
      </p>
      {view.items.length ? (
        <ul className="mt-3 space-y-2">
          {view.items.map((item) => (
            <li key={item.id} data-action={item.action} className={`rounded border p-3 ${TONES[item.action]}`}>
              <p className="font-medium">
                <span>{item.label || BOOKING_NEXT_ACTION_LABELS[item.action]}:</span>{" "}
                <Link href={item.href} className="inline-flex min-h-11 items-center underline">{item.title}</Link>
                {item.venueName ? ` at ${item.venueName}` : ""}
              </p>
              <p className="mt-1 text-sm text-slate-200">{item.reason}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-slate-300">No open bookings to advise on.</p>
      )}
    </SurfaceCard>
  );
}
