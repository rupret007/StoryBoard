"use client";

import { ONBOARDING_GREETING, parseInviteInput } from "@storyboard/shared";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";
import { DuderAvatar } from "@/components/brand/DuderAvatar";
import { ReportProblem } from "@/components/report-problem";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiFetch } from "@/lib/api";

export function OnboardingGate({ canCreateFirstWorkspace, requiresCohortCode = false, version }: {
  canCreateFirstWorkspace: boolean;
  requiresCohortCode?: boolean;
  /** Required: this gate renders instead of the app shell, so it must carry the control itself. */
  version: string;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [cohortCode, setCohortCode] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"create" | "invite" | null>(null);

  async function onCreateArtist(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy("create");
    try {
      await apiFetch("/onboarding/artist", {
        method: "POST",
        json: { name: name.trim(), ...(requiresCohortCode ? { cohortCode: cohortCode.trim() } : {}) }
      });
      window.location.replace("/setup");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not create your band workspace"
      );
    } finally {
      setBusy(null);
    }
  }

  async function onAcceptInvite(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy("invite");
    try {
      await apiFetch("/memberships/invites/accept", {
        method: "POST",
        json: { token: parseInviteInput(token) }
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept invite");
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[var(--canvas)] px-6 py-16">
      <div className="w-full max-w-lg space-y-10">
        <div>
          <BandDuderLogo className="mb-6 h-10 w-auto" />
          <div className="flex items-start gap-3">
            <DuderAvatar size="lg" />
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                Welcome to BandDuder
              </h1>
              <p className="mt-2 text-sm text-[var(--text-secondary)]">{ONBOARDING_GREETING}</p>
            </div>
          </div>
          <p className="mt-4 text-sm text-[var(--text-secondary)]">
            {requiresCohortCode
              ? "Use your cohort code to start a new band. To join an existing band, use the invitation link from its owner."
              : canCreateFirstWorkspace
              ? "Each band is its own workspace. Name yours to start, or paste an invitation to join one. Invite bandmates after the band exists. Nothing is emailed until you share a link."
              : "BandDuder is invite-only. Ask a band owner for an invitation link, then paste it below."}
          </p>
        </div>

        {(canCreateFirstWorkspace || requiresCohortCode) && (
          <form
            onSubmit={(e) => void onCreateArtist(e)}
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] p-6"
          >
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Start a band
            </p>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              You become the owner. Songs, shows, and money stay in this band.
            </p>
            {requiresCohortCode && (
              <label className="mt-3 block text-sm text-[var(--text-secondary)]">
                Cohort code
                <input
                  required
                  className="sb-input mt-1 min-h-11"
                  value={cohortCode}
                  onChange={(e) => setCohortCode(e.target.value)}
                  maxLength={128}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="Paste your cohort code"
                />
              </label>
            )}
            <label className="mt-3 block text-sm text-[var(--text-secondary)]">
              Band name
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-[var(--surface-0)] px-3 text-base text-[var(--text-primary)]"
                placeholder="Your band name"
                autoComplete="organization"
              />
            </label>
            <button
              type="submit"
              disabled={busy !== null}
              className="sb-btn-primary mt-4 min-h-11 w-full"
            >
              {busy === "create" ? "Creating…" : "Create workspace"}
            </button>
          </form>
        )}

        <form
          onSubmit={(e) => void onAcceptInvite(e)}
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] p-6"
        >
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Join a band
          </p>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            Paste the invitation link a band owner shared. You join only that band.
          </p>
          <label className="mt-3 block text-sm text-[var(--text-secondary)]">
            Invitation link
            <input
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-[var(--surface-0)] px-3 font-mono text-sm text-[var(--text-primary)]"
              placeholder="Paste an invite link or token"
              autoComplete="off"
            />
          </label>
          <button
            type="submit"
            disabled={busy !== null}
            className="mt-4 min-h-11 w-full rounded-lg border border-[var(--control-border)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-2)] disabled:opacity-50"
          >
            {busy === "invite" ? "Accepting…" : "Accept invitation"}
          </button>
        </form>

        {error ? (
          <p role="alert" className="text-center text-sm text-amber-200/90">{error}</p>
        ) : null}

        {/* A signed-in person with no band never reaches the app shell, so the control is mounted here. */}
        <div className="text-center">
          <ReportProblem version={version} />
        </div>
      </div>
    </main>
  );
}
