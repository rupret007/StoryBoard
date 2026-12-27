"use client";

import {
  TEAM_INVITE_HEADING,
  TEAM_MEMBERS_PAGE_SIZE,
  TEAM_ROLE_CONFIRM_HEADING,
  TEAM_ROLE_HINTS,
  TEAM_ROLE_POLICY,
  TEAM_ROLE_PRODUCT_NAMES,
  teamRoleChangeNeedsPro
} from "@storyboard/shared";
import { EmptyState } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { BAND_SHOW_TIME_ZONE, formatBandLocalDate, formatBandLocalDateTime, safeTimeZone } from "@/lib/band-local-time";

type MemberRow = {
  id: string;
  operatorId: string;
  artistId: string;
  role: string;
  operator: { id: string; email: string; name: string | null };
};

type InviteRow = {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  createdAt: string;
  deliveredAt: string | null;
  deliveryChannel: string;
  deliveryLastError: string | null;
};

function deliveryLabel(inv: InviteRow, timeZone: string): string {
  switch (inv.deliveryChannel) {
    case "gmail_draft":
      return inv.deliveredAt
        ? `Draft ready - not sent · ${formatBandLocalDateTime(inv.deliveredAt, timeZone)}`
        : "Draft only - not sent";
    case "mock":
      return "No email sent - share the invite link";
    case "failed":
      return inv.deliveryLastError
        ? `Delivery failed · ${inv.deliveryLastError.slice(0, 80)}`
        : "Delivery failed";
    case "skipped":
      return "Skipped";
    default:
      return "Preparing a draft - no email sent";
  }
}

const ROLES = ["owner", "member", "viewer"] as const;

function productRole(role: string) {
  return TEAM_ROLE_PRODUCT_NAMES[role as keyof typeof TEAM_ROLE_PRODUCT_NAMES] ?? role;
}

/**
 * Free bands cannot raise a mate's access, so say so before the tap and point
 * at the path that does work: remove the mate, then invite them again with the
 * right role. Returns null when the change is not the Pro-gated one.
 */
function freeRoleChangeAdvice(planTier: "FREE" | "PRO" | null | undefined, from: string, to: string, email: string) {
  if (planTier !== "FREE" || !teamRoleChangeNeedsPro(from, to)) return null;
  return `Increasing access needs BandDuder Pro. On Free, remove ${email} and invite them again as ${productRole(to)}.`;
}

/** Same warning for the role panel, before a specific new role is tapped. */
function freeRolePanelAdvice(planTier: "FREE" | "PRO" | null | undefined, currentRole: string, email: string) {
  if (planTier !== "FREE" || !ROLES.some((role) => teamRoleChangeNeedsPro(currentRole, role))) return null;
  return `Increasing access needs BandDuder Pro. On Free, remove ${email} and invite them again with the right role.`;
}

function rolePolicy(role: string) {
  return TEAM_ROLE_POLICY[role as keyof typeof TEAM_ROLE_POLICY] ?? TEAM_ROLE_POLICY.viewer;
}

export function TeamClient({
  artistId,
  selectedBandName = "This band",
  isOwner,
  planTier = null,
  initialMembers,
  initialInvites,
  currentOperatorId,
  loadError = false,
  timeZone = BAND_SHOW_TIME_ZONE
}: {
  artistId: string;
  selectedBandName?: string;
  isOwner: boolean;
  planTier?: "FREE" | "PRO" | null;
  initialMembers: MemberRow[];
  initialInvites: InviteRow[];
  currentOperatorId: string;
  loadError?: boolean;
  timeZone?: string | null;
}) {
  const bandZone = safeTimeZone(timeZone);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [bandName, setBandName] = useState("");
  const [inviteRole, setInviteRole] = useState<string>("member");
  const [error, setError] = useState<string | null>(null);
  const [inviteResult, setInviteResult] = useState<{ url: string; email: string; expires: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [reissued, setReissued] = useState<{ id: string; url: string; email: string; expires: string } | null>(null);
  const [reissueCopied, setReissueCopied] = useState(false);
  const [createdBand, setCreatedBand] = useState<string | null>(null);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [pendingChange, setPendingChange] = useState<{ operatorId: string; email: string; from: string; to: string } | null>(null);
  const [memberPage, setMemberPage] = useState(0);

  async function refresh() {
    router.refresh();
  }

  if (!isOwner) {
    return (
      <EmptyState
        title="Owner only"
        description="Only a band owner can invite bandmates or start another band."
      />
    );
  }

  async function onInvite(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setInviteResult(null);
    setBusy(true);
    try {
      const res = await apiFetch<{
        inviteId: string;
        token: string;
        acceptUrl: string;
        expiresAt: string;
      }>("/memberships/invites", {
        method: "POST",
        json: {
          artistId,
          email: email.trim(),
          role: inviteRole
        },
        artistId
      });
      setInviteResult({ url: res.acceptUrl, email: email.trim(), expires: res.expiresAt });
      setCopied(false);
      setEmail("");
      await refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not create invitation"
      );
    } finally {
      setBusy(false);
    }
  }

  async function createBand(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const name = bandName.trim();
      await apiFetch("/onboarding/additional-artist", {
        method: "POST", artistId, json: { name, sourceArtistId: artistId }
      });
      setBandName("");
      setCreatedBand(name);
      router.refresh();
    } catch (err) {
      setError(`${err instanceof Error ? err.message : "Could not confirm the new workspace"}. Check the band selector before trying again.`);
    } finally { setBusy(false); }
  }

  async function reissueInvite(invite: InviteRow) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ inviteId: string; acceptUrl: string; expiresAt: string }>(
        `/memberships/invites/${invite.id}/reissue`,
        { method: "POST", json: { artistId }, artistId }
      );
      setReissued({ id: invite.id, url: res.acceptUrl, email: invite.email, expires: res.expiresAt });
      setReissueCopied(false);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create a new invite link");
    } finally {
      setBusy(false);
    }
  }

  async function revokeInvite(id: string) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/memberships/invites/${id}/revoke`, {
        method: "POST",
        json: { artistId },
        artistId
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Change could not be confirmed. Refresh and check before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function changeRole(operatorId: string, role: string) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/memberships", {
        method: "PATCH",
        json: { artistId, operatorId, role, expectedRole: pendingChange?.from },
        artistId
      });
      setPendingChange(null);
      setInspectedId(null);
      await refresh();
    } catch (err) {
      const advice = pendingChange
        ? freeRoleChangeAdvice(planTier, pendingChange.from, role, pendingChange.email)
        : null;
      if (err instanceof Error && "status" in err && err.status === 402 && advice) {
        setError(advice);
      } else if (err instanceof Error && "status" in err && err.status === 403) {
        setError(`Only an ${TEAM_ROLE_PRODUCT_NAMES.owner} can change roles. Refresh to check your access.`);
      } else {
        setError(err instanceof Error ? err.message : "Change could not be confirmed. Refresh and check before retrying.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(operatorId: string) {
    if (!confirm("Remove this member from the artist?")) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ artistId, operatorId });
      await apiFetch(`/memberships?${qs.toString()}`, {
        method: "DELETE",
        artistId
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Change could not be confirmed. Refresh and check before retrying.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
          {TEAM_INVITE_HEADING}
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Manage access to this band. Invitations need to be shared or sent manually.
        </p>
      </div>

      {error && !pendingChange ? (
        <p role="alert" className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
          {error}
        </p>
      ) : null}
      {loadError ? <div role="alert" className="rounded border border-amber-500/30 p-4">
        <p>Some team information could not be loaded. Existing members or invites may be missing.</p>
        <button type="button" onClick={() => router.refresh()} className="mt-2 underline">Retry team</button>
      </div> : null}
      {inviteResult ? (
        <div role="status" className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 text-sm">
          <p>No email has been sent. Share this link with {inviteResult.email}.</p>
          <input aria-label="Invitation link" readOnly value={inviteResult.url} onFocus={(e) => e.target.select()}
            className="w-full rounded bg-[var(--surface-0)] p-2 text-xs min-h-11" />
          <button type="button" className="min-h-11 underline" onClick={() => {
            void navigator.clipboard.writeText(inviteResult.url).then(() => setCopied(true)).catch(() => setError("Select the invitation link and copy it manually."));
          }}>{copied ? "Link copied" : "Copy invitation link"}</button>
          <p className="text-xs">Expires {formatBandLocalDate(inviteResult.expires, bandZone)}. Keep this link until your bandmate joins.</p>
        </div>
      ) : null}

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] p-6">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          {TEAM_INVITE_HEADING}
        </h2>
        <form
          onSubmit={(e) => void onInvite(e)}
          className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <label className="block flex-1 text-xs text-[var(--text-muted)]">
            Email
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-3 py-2 text-sm text-[var(--text-primary)]"
              placeholder="colleague@example.com"
            />
          </label>
          <label className="block text-xs text-[var(--text-muted)]">
            Role
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-3 py-2 text-sm text-[var(--text-primary)] sm:w-40"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {productRole(r)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[#05080d] disabled:opacity-50"
          >
            Invite
          </button>
        </form>
        <ul className="mt-4 space-y-1 text-xs text-[var(--text-muted)]">
          {ROLES.map((role) => (
            <li key={role}>
              <span className="font-semibold text-[var(--text-secondary)]">{productRole(role)}.</span>{" "}
              {TEAM_ROLE_HINTS[role].hint} {rolePolicy(role).approve} {rolePolicy(role).send} {rolePolicy(role).settings}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          Pending invitations
        </h2>
        {initialInvites.length === 0 && !loadError ? (
          <p className="mt-3 text-sm text-[var(--text-muted)]">
            No pending invites.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-1)]">
            {initialInvites.map((inv) => (
              <li
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div>
                  <p className="font-medium text-[var(--text-primary)]">
                    {inv.email}
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    {productRole(inv.role)} · expires{" "}
                    {formatBandLocalDate(inv.expiresAt, bandZone)}
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    {deliveryLabel(inv, bandZone)}
                  </p>
                </div>
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  {reissued?.id === inv.id ? (
                    <div role="status" className="w-full space-y-2 text-sm">
                      <p>No email was sent. The previous link no longer works. Share this new link with {inv.email}.</p>
                      <input
                        aria-label={`Refreshed invitation link for ${inv.email}`}
                        readOnly
                        value={reissued.url}
                        onFocus={(event) => event.target.select()}
                        className="min-h-11 w-full rounded bg-[var(--surface-0)] p-2 text-xs"
                      />
                      <button
                        type="button"
                        className="min-h-11 underline"
                        onClick={() => {
                          void navigator.clipboard.writeText(reissued.url).then(() => setReissueCopied(true)).catch(() => setError("Select the invitation link and copy it manually."));
                        }}
                      >
                        {reissueCopied ? "Link copied" : "Copy new invite link"}
                      </button>
                      <p className="text-xs">Expires {formatBandLocalDate(reissued.expires, bandZone)}.</p>
                    </div>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`New invite link for ${inv.email}`}
                    onClick={() => void reissueInvite(inv)}
                    className="min-h-11 px-2 text-xs font-medium text-[var(--text-primary)] underline disabled:opacity-50"
                  >
                    New invite link
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`Revoke invitation for ${inv.email}`}
                    onClick={() => void revokeInvite(inv.id)}
                    className="min-h-11 px-2 text-xs font-medium text-amber-200 hover:underline disabled:opacity-50"
                  >
                    Revoke
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          Members
        </h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          {selectedBandName}. Tap a role to see who can send, approve, or only view.
        </p>
        {initialMembers.length === 0 && !loadError ? (
          <p className="mt-3 text-sm text-[var(--text-muted)]">
            No members yet.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-1)]">
            {initialMembers
              .slice(memberPage * TEAM_MEMBERS_PAGE_SIZE, memberPage * TEAM_MEMBERS_PAGE_SIZE + TEAM_MEMBERS_PAGE_SIZE)
              .map((m) => {
                const policy = rolePolicy(m.role);
                const open = inspectedId === m.id;
                return (
                  <li key={m.id} className="space-y-3 px-4 py-3 text-sm text-[var(--text-secondary)]">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-words font-medium text-[var(--text-primary)]">
                          {m.operator.email}
                        </p>
                        {m.operator.name ? (
                          <p className="text-xs text-[var(--text-muted)]">
                            {m.operator.name}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          aria-label={`Role for ${m.operator.email}`}
                          aria-expanded={open}
                          disabled={busy}
                          onClick={() => { setPendingChange(null); setError(null); setInspectedId(m.id); }}
                          className="sb-btn-secondary min-h-11 px-3 text-sm"
                        >
                          {productRole(m.role)}
                        </button>
                        {m.operatorId !== currentOperatorId ? (
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Remove ${m.operator.email}`}
                            onClick={() => void removeMember(m.operatorId)}
                            className="min-h-11 px-2 text-xs font-medium text-amber-200 hover:underline disabled:opacity-50"
                          >
                            Remove
                          </button>
                        ) : (
                          <span className="text-xs text-[var(--text-muted)]">
                            You
                          </span>
                        )}
                      </div>
                    </div>
                    {open ? (
                      <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3">
                        <p className="font-medium text-[var(--text-primary)]">
                          {selectedBandName} · {m.operator.name ?? m.operator.email}
                        </p>
                        <p>{policy.summary}</p>
                        <p>{policy.view}</p>
                        <p>{policy.approve}</p>
                        <p>{policy.send}</p>
                        <p>{policy.settings}</p>
                        {m.operatorId !== currentOperatorId ? (
                          <div className="space-y-2 pt-1">
                            {freeRolePanelAdvice(planTier, m.role, m.operator.email) ? (
                              <p role="note" className="text-sm text-[var(--text-primary)]">
                                {freeRolePanelAdvice(planTier, m.role, m.operator.email)}
                              </p>
                            ) : null}
                            <div className="flex flex-wrap gap-2">
                            {ROLES.filter((role) => role !== m.role).map((role) => (
                              <button
                                key={role}
                                type="button"
                                disabled={busy}
                                aria-label={`Change ${m.operator.email} to ${productRole(role)}`}
                                onClick={() => setPendingChange({
                                  operatorId: m.operatorId,
                                  email: m.operator.email,
                                  from: m.role,
                                  to: role
                                })}
                                className="sb-btn-secondary min-h-11"
                              >
                                Change to {productRole(role)}
                              </button>
                            ))}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
          </ul>
        )}
        {initialMembers.length > TEAM_MEMBERS_PAGE_SIZE ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              aria-label="Previous members"
              disabled={memberPage === 0}
              onClick={() => setMemberPage((page) => Math.max(0, page - 1))}
              className="sb-btn-secondary min-h-11"
            >
              Previous members
            </button>
            <button
              type="button"
              aria-label="Next members"
              disabled={(memberPage + 1) * TEAM_MEMBERS_PAGE_SIZE >= initialMembers.length}
              onClick={() => setMemberPage((page) => page + 1)}
              className="sb-btn-secondary min-h-11"
            >
              Next members
            </button>
          </div>
        ) : null}
        {pendingChange ? (
          <div
            role="dialog"
            aria-modal="false"
            aria-labelledby="team-role-confirm-heading"
            className="mt-4 space-y-3 wrap-anywhere rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-4"
          >
            <h2
              id="team-role-confirm-heading"
              tabIndex={-1}
              ref={(node) => { node?.focus(); }}
              className="text-lg font-semibold text-[var(--text-primary)]"
            >
              {TEAM_ROLE_CONFIRM_HEADING}
            </h2>
            <p className="text-sm text-[var(--text-secondary)]">
              <strong className="block text-[var(--text-primary)]">{selectedBandName}</strong>
              <span className="block">{pendingChange.email}</span>
            </p>
            <p className="text-sm text-[var(--text-secondary)]">
              <strong className="block text-[var(--text-primary)]">Change {productRole(pendingChange.from)} to {productRole(pendingChange.to)}?</strong>
              {" "}{rolePolicy(pendingChange.to).approve} {rolePolicy(pendingChange.to).send} {rolePolicy(pendingChange.to).settings}
            </p>
            {freeRoleChangeAdvice(planTier, pendingChange.from, pendingChange.to, pendingChange.email) ? (
              <p role="note" className="text-sm text-[var(--text-primary)]">
                {freeRoleChangeAdvice(planTier, pendingChange.from, pendingChange.to, pendingChange.email)}
              </p>
            ) : null}
            {error && <p role="alert" className="text-sm text-amber-200">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                aria-label="Confirm role change"
                onClick={() => void changeRole(pendingChange.operatorId, pendingChange.to)}
                className="sb-btn-primary min-h-11"
              >
                Confirm role change
              </button>
              <button
                type="button"
                disabled={busy}
                aria-label="Cancel role change"
                onClick={() => { setPendingChange(null); setError(null); }}
                className="sb-btn-secondary min-h-11"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
      </section>
      <section className="rounded-2xl border border-[var(--border)] p-6">
        <h2 className="text-sm font-semibold">Start another band</h2>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          A new band starts empty. Members, songs, shows, and money stay with this band. Switch to it from the band menu, then invite its bandmates here.
        </p>
        <form onSubmit={(e) => void createBand(e)} className="mt-4 space-y-3">
          <label className="block text-sm">New band name
            <input required value={bandName} onChange={(e) => setBandName(e.target.value)}
              placeholder="Band name"
              autoComplete="organization"
              className="mt-1 block min-h-11 w-full rounded border border-[var(--border)] bg-[var(--surface-0)] px-3 text-base" />
          </label>
          <button type="submit" disabled={busy || !bandName.trim()} className="inline-flex min-h-11 items-center rounded bg-[var(--accent)] px-4 text-sm font-semibold text-[#05080d] disabled:opacity-50">Create separate band</button>
        </form>
        {createdBand ? (
          <p role="status" className="mt-3 text-sm text-[var(--text-secondary)]">
            {createdBand} is ready. Open the band menu and switch to it. It starts empty - invite bandmates from Team once you are in it.
          </p>
        ) : null}
      </section>
    </div>
  );
}
