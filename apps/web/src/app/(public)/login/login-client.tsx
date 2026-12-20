"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { WaitlistInlineForm } from "@/components/landing/waitlist-inline-form";

function LoginContent({ apiBase, showDevLogin }: { apiBase: string; showDevLogin: boolean }) {
  const params = useSearchParams();
  const authError = params.get("authError");
  const next = params.get("next");
  const invite = params.get("invite");

  const queryParams = new URLSearchParams();
  if (invite) queryParams.set("invite", invite);
  if (next) queryParams.set("next", next);
  const querySuffix = queryParams.toString() ? `?${queryParams.toString()}` : "";

  return (
    <>
      {authError ? (
        <div role="alert" className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm">
          <AuthErrorMessage error={authError} />
        </div>
      ) : null}

      <a
        href={`${apiBase}/auth/operator/google/start${querySuffix}`}
        className="mt-6 inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-95"
      >
        Continue with Google
      </a>

      {showDevLogin ? (
        <a
          href={`${apiBase}/auth/dev/login${querySuffix}`}
          className="mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-[var(--control-border)] px-4 py-2.5 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"
        >
          Dev login (local only)
        </a>
      ) : null}

      <p className="mt-4 text-xs text-[var(--text-muted)]">
        New here? BandDuder is invite-only. Sign in from the invitation link your band owner shared.
      </p>
    </>
  );
}

function AuthErrorMessage({ error }: { error: string }) {
  switch (error) {
    case "not_invited":
      return (
        <div>
          <p className="text-amber-200">
            That Google account isn&apos;t on a BandDuder band yet. BandDuder is invite-only right now.
          </p>
          <div className="mt-4">
            <p className="mb-2 text-xs text-[var(--text-muted)]">Join the waitlist and we&apos;ll reach out when your band can get in.</p>
            <WaitlistInlineForm compact />
          </div>
          <p className="mt-3 text-xs text-[var(--text-muted)]">
            If you have an invite link, open that link directly.
          </p>
        </div>
      );
    case "google_sign_in_cancelled":
      return <p className="text-amber-200">Sign-in was cancelled.</p>;
    case "invalid_state":
      return <p className="text-amber-200">Sign-in expired. Try again.</p>;
    default:
      return <p className="text-amber-200">Sign-in did not finish. Try again.</p>;
  }
}

export function LoginClient({ apiBase, showDevLogin }: { apiBase: string; showDevLogin: boolean }) {
  return (
    <Suspense fallback={null}>
      <LoginContent apiBase={apiBase} showDevLogin={showDevLogin} />
    </Suspense>
  );
}
