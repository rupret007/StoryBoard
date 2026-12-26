"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { BandMember } from "@/lib/types";

export type RosterMember = Pick<BandMember, "id" | "name" | "roles" | "instruments" | "active"> & { updatedAt: string };
type MemberUpdate = Partial<Omit<RosterMember, "id" | "updatedAt">>;

function confirmsSave(snapshot: RosterMember[] | null, saved: RosterMember) {
  const row = snapshot?.find((member) => member.id === saved.id);
  if (!row) return false;
  return row.updatedAt > saved.updatedAt ||
    (row.updatedAt === saved.updatedAt && row.name === saved.name && row.active === saved.active &&
      JSON.stringify(row.roles) === JSON.stringify(saved.roles) &&
      JSON.stringify(row.instruments) === JSON.stringify(saved.instruments));
}

export function BandMembers({
  artistId,
  initialMembers
}: {
  artistId: string | null;
  initialMembers: RosterMember[] | null;
}) {
  const [roster, setRoster] = useState({ snapshot: initialMembers, pending: new Map<string, RosterMember>() });
  const [editing, setEditing] = useState<RosterMember | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  if (roster.snapshot !== initialMembers) {
    // A profile-triggered refresh may have read the roster before a save committed.
    const pending = new Map(roster.pending);
    roster.pending.forEach((saved) => {
      if (confirmsSave(initialMembers, saved)) pending.delete(saved.id);
    });
    setRoster({ snapshot: initialMembers, pending });
  }

  let members = initialMembers;
  if (members && roster.pending.size > 0) {
    const merged = new Map(members.map((member) => [member.id, member]));
    roster.pending.forEach((saved) => merged.set(saved.id, saved));
    members = Array.from(merged.values()).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  }

  function openEditor(member: RosterMember | "new" | null) {
    setEditing(member);
    setError(null);
    setStatus("");
  }

  async function saveMember(member: RosterMember | null, json: MemberUpdate) {
    if (!artistId || !members || busy) return;
    setBusy(true);
    setError(null);
    setStatus("");
    try {
      const apiFetch = scopedApiFetch(artistId);
      const saved = member
        ? await apiFetch<RosterMember>(`/manager/members/${encodeURIComponent(member.id)}`, { method: "PATCH", json })
        : await apiFetch<RosterMember>("/manager/members", { method: "POST", json });
      setRoster((current) => {
        const pending = new Map(current.pending);
        if (confirmsSave(current.snapshot, saved)) pending.delete(saved.id);
        else pending.set(saved.id, saved);
        return { ...current, pending };
      });
      setEditing(null);
      setStatus(`${saved.name} ${member ? "updated" : "added"}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the band member.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard id="band-members" className="scroll-mt-24">
      <BandMembersLanding />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Band members</h2>
        {artistId && members && !editing ? (
          <button id="band-members-add" type="button" className="sb-btn-primary" disabled={busy} onClick={() => openEditor("new")}>
            Add member
          </button>
        ) : null}
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-red-300">{error}</p> : null}
      {status ? <p role="status" className="mt-2 text-sm">{status}</p> : null}
      {members === null ? (
        <p role="alert" className="mt-3 text-sm text-amber-200">Band members could not be loaded. Reload this page to try again.</p>
      ) : members.length === 0 && editing !== "new" ? (
        <p className="mt-3 text-sm text-[var(--text-muted)]">
          {artistId ? "No members yet. Add the people who play in this band." : "No members yet."}
        </p>
      ) : null}
      {artistId && members && editing === "new" ? (
        <MemberForm busy={busy} onSave={(json) => saveMember(null, json)} onCancel={() => openEditor(null)} />
      ) : null}
      {members?.length ? (
        <ul className="mt-3 divide-y divide-[var(--border)]">
          {members.map((member) => (
            <li key={member.id} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 break-words">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 font-medium">{member.name}</h3>
                    <Badge variant={member.active ? "success" : "neutral"}>{member.active ? "Active" : "Inactive"}</Badge>
                  </div>
                  {member.roles.length ? <p className="text-sm text-[var(--text-muted)]">Roles · {member.roles.join(", ")}</p> : null}
                  {member.instruments.length ? <p className="text-sm text-[var(--text-muted)]">Instruments · {member.instruments.join(", ")}</p> : null}
                </div>
                {artistId && !editing ? (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="sb-btn-secondary" disabled={busy} aria-label={`Edit ${member.name}`} onClick={() => openEditor(member)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="sb-btn-secondary"
                      disabled={busy}
                      aria-label={`${member.active ? "Deactivate" : "Reactivate"} ${member.name}`}
                      onClick={() => void saveMember(member, { active: !member.active })}
                    >
                      {member.active ? "Deactivate" : "Reactivate"}
                    </button>
                  </div>
                ) : null}
              </div>
              {artistId && editing !== "new" && editing?.id === member.id ? (
                <MemberForm
                  member={editing}
                  busy={busy}
                  onSave={(json) => saveMember(editing, json)}
                  onCancel={() => openEditor(null)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </SurfaceCard>
  );
}

/**
 * Opened from a lineup next step (Shows, Today): land on this card, with Add
 * member in reach, instead of on the booking facts at the top of Band profile.
 */
function BandMembersLanding() {
  useEffect(() => {
    if (window.location.hash !== "#band-members") return;
    document.getElementById("band-members")?.scrollIntoView({ block: "start" });
    document.getElementById("band-members-add")?.focus({ preventScroll: true });
  }, []);
  return null;
}

function MemberForm({
  member,
  busy,
  onSave,
  onCancel
}: {
  member?: RosterMember;
  busy: boolean;
  onSave: (json: MemberUpdate) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(member?.name ?? "");
  const [roles, setRoles] = useState(member?.roles.join(", ") ?? "");
  const [instruments, setInstruments] = useState(member?.instruments.join(", ") ?? "");
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameInput.current?.focus();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    const json: MemberUpdate = {};
    if (name.trim() !== member?.name) json.name = name.trim();
    if (roles !== member?.roles.join(", ")) json.roles = roles.split(",").map((role) => role.trim()).filter(Boolean);
    if (instruments !== member?.instruments.join(", ")) json.instruments = instruments.split(",").map((instrument) => instrument.trim()).filter(Boolean);
    if (Object.keys(json).length > 0) void onSave(json);
    else onCancel();
  }

  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy} className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className="sb-label">Name</span>
          <input ref={nameInput} className="sb-input mt-1.5" required maxLength={160} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="block">
          <span className="sb-label">Roles (comma separated)</span>
          <input className="sb-input mt-1.5" value={roles} onChange={(event) => setRoles(event.target.value)} />
        </label>
        <label className="block">
          <span className="sb-label">Instruments (comma separated)</span>
          <input className="sb-input mt-1.5" value={instruments} onChange={(event) => setInstruments(event.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button type="submit" className="sb-btn-primary" disabled={!name.trim()}>
            {busy ? "Saving…" : member ? "Save member" : "Add member"}
          </button>
          <button type="button" className="sb-btn-secondary" onClick={onCancel}>Cancel</button>
        </div>
      </fieldset>
    </form>
  );
}
