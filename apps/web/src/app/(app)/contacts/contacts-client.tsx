"use client";

import { venueContactEmailSchema } from "@storyboard/shared";
import { EmptyState, SurfaceCard } from "@storyboard/ui";
import { Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch } from "@/lib/api";
import type { Contact, Venue } from "@/lib/types";

const KINDS = ["general", "promoter", "venue_staff"] as const;

export function ContactsClient({
  initialContacts,
  editContact,
  editUnavailable,
  initialVenueId,
  venues,
  loadError,
  contextError,
  artistId,
  canManage
}: {
  initialContacts: Contact[];
  editContact: Contact | null;
  editUnavailable: boolean;
  initialVenueId: string;
  venues: Venue[];
  loadError?: string;
  contextError?: string;
  artistId: string | null;
  canManage: boolean;
}) {
  const router = useRouter();
  const [fullName, setFullName] = useState("");
  const [contactKind, setContactKind] =
    useState<(typeof KINDS)[number]>("general");
  const [email, setEmail] = useState(editContact?.email ?? "");
  const [saved, setSaved] = useState(false);
  const [venueId, setVenueId] = useState(initialVenueId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function saveContact(e: React.FormEvent) {
    e.preventDefault();
    if (editUnavailable) return;
    if (!artistId || !canManage || loadError) { setError("Contact changes are disabled until BandDuder can verify member or owner access."); return; }
    if (editContact && !venueContactEmailSchema.safeParse(email.trim()).success) {
      setError("Enter a valid contact email.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (editContact) {
        await apiFetch(`/contacts/${encodeURIComponent(editContact.id)}`, {
          method: "PATCH", artistId, json: { email: email.trim() }
        });
        setSaved(true);
        router.refresh();
        return;
      }
      await apiFetch("/contacts", {
        method: "POST",
        artistId,
        json: {
          fullName: fullName.trim(),
          contactKind,
          email: email.trim() || undefined,
          venueId: venueId || undefined
        }
      });
      setFullName("");
      setEmail("");
      setVenueId("");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the contact");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      {loadError ? (
        <div role="alert" className="text-sm text-amber-200">
          {loadError} <button className="sb-btn-secondary" onClick={() => router.refresh()}>Reload contacts</button>
        </div>
      ) : null}
      {!loadError && contextError ? (
        <div role="alert" className="text-sm text-amber-200">
          {contextError} <button type="button" className="sb-btn-secondary" onClick={() => router.refresh()}>Reload venues</button>
        </div>
      ) : null}
      {!loadError && !contextError && editUnavailable ? (
        <div role="alert" className="text-sm text-[var(--warning)]">
          This contact is no longer linked to that venue.{" "}
          <Link className="sb-btn-secondary" href="/contacts">Reload contacts</Link>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-rose-300">
          {error}
        </p>
      ) : null}

      {!loadError && !canManage ? <p role="status" className="text-sm text-[var(--text-muted)]">Read-only access. An owner or member can add contacts.</p> : null}
      {!editUnavailable && <fieldset className="m-0 min-w-0 border-0 p-0" disabled={!canManage || Boolean(loadError)} aria-disabled={!canManage || Boolean(loadError)}>
      <SurfaceCard id="add-contact" className="scroll-mt-20">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          {editContact ? "Update contact email" : "Add contact"}
        </h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          {editContact ? "Only the email address will change." : "Promoters, venue staff, or general - link to a venue when it helps outreach."}
        </p>
        <form
          className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(ev) => void saveContact(ev)}
        >
          <label className="sm:col-span-2">
            <span className="sb-label">Full name</span>
            <input
              required
              className="sb-input mt-1.5"
              readOnly={Boolean(editContact)}
              value={editContact?.fullName ?? fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </label>
          <label>
            <span className="sb-label">Kind</span>
            <select
              className="sb-select mt-1.5"
              disabled={Boolean(editContact)}
              value={editContact?.contactKind ?? contactKind}
              onChange={(e) =>
                setContactKind(e.target.value as (typeof KINDS)[number])
              }
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {k.replace("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="sb-label">Email</span>
            <input
              type="email"
              required={Boolean(editContact)}
              readOnly={busy}
              className="sb-input mt-1.5"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setSaved(false); }}
            />
          </label>
          <div className="sm:col-span-2">
            <label htmlFor="contact-venue" className="sb-label">Venue</label>
            <select
              id="contact-venue"
              className="sb-select mt-1.5"
              disabled={Boolean(editContact)}
              value={venueId}
              onChange={(e) => setVenueId(e.target.value)}
            >
              <option value="">None</option>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.city})
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end sm:col-span-2">
            <button type="submit" disabled={busy} className="sb-btn-primary">
              {editContact ? (busy ? "Saving…" : "Save email") : "Create contact"}
            </button>
          </div>
        </form>
        {saved ? <p role="status" className="mt-3 text-sm text-[var(--text-primary)]">Email saved for {editContact?.fullName}.</p> : null}
      </SurfaceCard>
      </fieldset>}

      {loadError ? null : initialContacts.length === 0 ? (
        <EmptyState
          title="No contacts"
          description="Build your promoter and venue rolodex - linked venues help command-driven outreach."
          icon={<Users className="h-6 w-6" />}
        />
      ) : (
        <SurfaceCard padding="none" className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Kind</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Venue</th>
                </tr>
              </thead>
              <tbody>
                {initialContacts.map((c) => (
                  <tr
                    key={c.id}
                    className="border-b border-[var(--border)] hover:bg-[var(--surface-0)]/80"
                  >
                    <td className="px-4 py-3 font-medium text-[var(--text-primary)]">
                      {c.fullName}
                    </td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">
                      {c.contactKind}
                    </td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">
                      {c.email ?? "-"}
                    </td>
                    <td className="px-4 py-3 text-[var(--text-muted)]">
                      {c.venue ? c.venue.name : "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SurfaceCard>
      )}
    </div>
  );
}
