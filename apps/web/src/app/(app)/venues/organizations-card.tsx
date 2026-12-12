"use client";

import { BOOKING_ORGANIZATION_KINDS, BOOKING_ORGANIZATION_KIND_LABELS, operatorActionErrorMessage, type BookingOrganizationKind, type BookingOrganizationSummary } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

export type OrganizationView = {
  id: string;
  name: string;
  kind: BookingOrganizationKind;
  notes: string | null;
  venues: { id: string; name: string; city: string }[];
  summary: BookingOrganizationSummary;
};
type VenueOption = { id: string; name: string; city: string };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summaryLine(summary: BookingOrganizationSummary) {
  const parts = [count(summary.venueCount, "room"), `${count(summary.showsPlayed, "show")} played`];
  if (summary.showsAhead) parts.push(`${summary.showsAhead} ahead`);
  if (summary.openBookings) parts.push(count(summary.openBookings, "open booking"));
  if (summary.doNotContact) parts.push(`${summary.doNotContact} do not contact`);
  return parts.join(", ");
}

/** Promoters and groups that book several rooms. Grouping only; nothing is contacted. */
export function OrganizationsCard({ artistId, canManage, organizations, venues, loadError }: {
  artistId: string | null; canManage: boolean; organizations: OrganizationView[] | null; venues: VenueOption[]; loadError: boolean;
}) {
  const router = useRouter();
  const api = scopedApiFetch(artistId);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<BookingOrganizationKind>("promoter");
  const [editing, setEditing] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (loadError || !organizations) {
    return <SurfaceCard><h2 className="text-lg font-semibold">Promoters and groups</h2><p role="alert" className="text-sm text-rose-200">Promoters and groups could not be loaded. Reload to try again.</p></SurfaceCard>;
  }

  async function run(work: () => Promise<unknown>, done: string, fallback: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await work();
      setMessage(done);
      router.refresh();
    } catch (cause) {
      setError(operatorActionErrorMessage(cause, fallback, [
        ["This band already has an organization with that name.", "This band already has an organization with that name. Open it below or enter another name."],
        ["Organization not found", "Reload the page and choose a group from the updated list."],
        ["Pick venues from this band's list.", "Reload the page and select rooms from the updated venue list."]
      ]));
    } finally {
      setBusy(false);
    }
  }

  const add = () => run(async () => {
    await api("/booking-organizations", { method: "POST", json: { name: name.trim(), kind } });
    setName("");
  }, "Group added.", "Could not check whether the group was saved. Refresh the page and check the list before adding it again.");

  const save = (id: string) => run(async () => {
    await api(`/booking-organizations/${encodeURIComponent(id)}/venues`, { method: "PUT", json: { venueIds: picked } });
    setEditing(null);
  }, "Rooms saved.", "Could not check whether the rooms were saved. Refresh the page and check the group before trying again.");

  return (
    <SurfaceCard>
      <h2 className="text-lg font-semibold">Promoters and groups</h2>
      <p className="text-sm text-slate-300">Group rooms booked by the same promoter, venue group, festival or agency. This only groups them; nobody is contacted.</p>
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : null}
      {message ? <p role="status" className="text-sm text-emerald-200">{message}</p> : null}
      {!organizations.length ? <p className="mt-2 text-sm text-slate-400">None yet.</p> : null}
      <ul className="mt-3 space-y-3">
        {organizations.map((org) => (
          <li key={org.id} data-testid="organization" className="rounded border border-slate-700 p-3">
            <p className="font-medium">{org.name} <span className="text-xs text-slate-400">{BOOKING_ORGANIZATION_KIND_LABELS[org.kind]}</span></p>
            <p className="text-sm text-slate-300">{summaryLine(org.summary)}</p>
            {org.venues.length ? <p className="text-sm">{org.venues.map((venue) => `${venue.name} (${venue.city})`).join(", ")}</p> : null}
            {canManage && editing !== org.id ? (
              <button type="button" className="mt-2 inline-flex min-h-11 items-center text-sm underline" disabled={busy} onClick={() => { setEditing(org.id); setPicked(org.venues.map((venue) => venue.id)); }}>Choose rooms</button>
            ) : null}
            {canManage && editing === org.id ? (
              <fieldset className="mt-2 space-y-1">
                <legend className="text-sm">Rooms {org.name} books</legend>
                {venues.map((venue) => (
                  <label key={venue.id} className="flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" checked={picked.includes(venue.id)} onChange={(event) => setPicked((current) => event.target.checked ? [...current, venue.id] : current.filter((id) => id !== venue.id))} />
                    {venue.name} ({venue.city})
                  </label>
                ))}
                <div className="flex gap-2">
                  <button type="button" className="inline-flex min-h-11 items-center rounded bg-slate-200 px-3 text-sm text-slate-900" disabled={busy} onClick={() => void save(org.id)}>Save rooms</button>
                  <button type="button" className="inline-flex min-h-11 items-center text-sm underline" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </fieldset>
            ) : null}
          </li>
        ))}
      </ul>
      {canManage ? (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <input aria-label="Promoter or group name" className="sb-input" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder="Promoter or group name" />
          <select aria-label="Promoter or group kind" className="sb-select" value={kind} onChange={(event) => setKind(event.target.value as BookingOrganizationKind)}>
            {BOOKING_ORGANIZATION_KINDS.map((value) => <option key={value} value={value}>{BOOKING_ORGANIZATION_KIND_LABELS[value]}</option>)}
          </select>
          <button type="button" className="inline-flex min-h-11 items-center rounded bg-slate-200 px-3 text-sm text-slate-900" disabled={busy || !name.trim()} onClick={() => void add()}>Add</button>
        </div>
      ) : null}
    </SurfaceCard>
  );
}
