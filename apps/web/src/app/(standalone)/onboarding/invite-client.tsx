"use client";

import { parseInviteInput, TEAM_ROLE_HINTS, TEAM_ROLE_PRODUCT_NAMES, type TeamInviteRole } from "@storyboard/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { clearStoredTodayMarks } from "@/app/(app)/dashboard/today-marks";
import { apiFetch } from "@/lib/api";
import { resetAnalytics } from "@/lib/observability/analytics";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";
import { ReportProblem } from "@/components/report-problem";
import { clearAllCachedStageSetlists } from "@/lib/stage-setlist-cache";

type InvitePreview = {
  artistName: string;
  role: TeamInviteRole;
  expiresAt: string;
};

const INVALID_INVITE_MESSAGE = "This invitation link is not valid for this account.";

export function InviteClient({ email, version }: { email: string; version: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const linkToken = parseInviteInput(searchParams.get("invite") ?? "");
  const hasInviteInUrl = searchParams.has("invite");
  const [enteredToken, setEnteredToken] = useState("");
  const token = hasInviteInUrl ? linkToken : enteredToken;
  const [previewResult, setPreviewResult] = useState<{
    token: string;
    email: string;
    details: InvitePreview | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!linkToken) return;
    let active = true;
    apiFetch<InvitePreview>("/memberships/invites/preview", {
      method: "POST",
      json: { token: linkToken }
    }).then(
      (details) => {
        if (active) setPreviewResult({ token: linkToken, email, details });
      },
      () => {
        if (active) setPreviewResult({ token: linkToken, email, details: null });
      }
    );
    return () => { active = false; };
  }, [linkToken, email]);

  const preview = previewResult?.token === linkToken && previewResult.email === email
    ? previewResult
    : null;
  const details = preview?.details;
  const role = details ? TEAM_ROLE_HINTS[details.role] : null;
  const joinLabel = details ? `Join ${details.artistName}` : "Join band";
  const visibleError = error ?? (preview && !details ? INVALID_INVITE_MESSAGE : null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await apiFetch("/memberships/invites/accept", {
        method: "POST",
        json: { token: parseInviteInput(token) }
      });
      router.push("/dashboard");
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not accept invitation"
      );
    } finally {
      setBusy(false);
    }
  }

  async function changeAccount() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/auth/logout", { method: "POST" });
      resetAnalytics();
      clearStoredTodayMarks();
      window.location.href = `/onboarding?invite=${encodeURIComponent(token)}`;
    } catch {
      setError("Sign-out could not be confirmed. Try again; your invitation stays here.");
    } finally {
      clearAllCachedStageSetlists();
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-16">
      <BandDuderLogo className="mb-6 h-10 w-auto" />
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">
        {details ? joinLabel : "Accept invitation"}
      </h1>
      <p className="mt-2 text-sm text-[var(--text-secondary)]">
        Signed in as {email}.{" "}
        {details && role
          ? `You'll join as ${TEAM_ROLE_PRODUCT_NAMES[details.role]} - ${role.hint} This link expires ${new Date(details.expiresAt).toLocaleDateString(undefined, { dateStyle: "long" })}.`
          : "Choose Join band to accept the invitation for this email."}
      </p>
      <button type="button" disabled={busy} className="mt-3 min-h-11 text-sm underline" onClick={() => void changeAccount()}>Use another account</button>
      <form
        onSubmit={(e) => void onSubmit(e)}
        className="mt-8 space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] p-6"
      >
        {hasInviteInUrl ? (
          <input type="hidden" name="invite" value={token} />
        ) : (
          <label className="block text-sm text-[var(--text-secondary)]">
            Token
            <input
              required
              value={token}
              onChange={(e) => setEnteredToken(e.target.value)}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
            />
          </label>
        )}
        <button
          type="submit"
          disabled={busy}
          className="min-h-11 w-full rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[#05080d] disabled:opacity-50"
        >
          {busy ? "Joining…" : joinLabel}
        </button>
        {visibleError ? (
          <p role="alert" className="text-sm text-amber-200/90">{visibleError}</p>
        ) : null}
      </form>
      <p className="mt-8 text-center text-sm text-[var(--text-muted)]">
        <Link href="/" className="text-[var(--accent)] hover:underline">
          Back to BandDuder
        </Link>
      </p>
      {/* This page runs outside the app shell, so the control is mounted here too. */}
      <div className="mt-4 text-center">
        <ReportProblem version={version} />
      </div>
    </div>
  );
}
