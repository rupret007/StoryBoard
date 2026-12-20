import type { Metadata } from "next";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";
import { publicApiBaseUrl } from "@/lib/api";
import { WaitlistInlineForm } from "@/components/landing/waitlist-inline-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in"
};

function firstParam(value: string | string[] | undefined): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim()) return value[0].trim();
  return null;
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

export default async function LoginPage({
  searchParams
}: {
  searchParams: Promise<{ authError?: string | string[]; next?: string | string[]; invite?: string | string[] }>;
}) {
  const resolved = await searchParams;
  const authError = firstParam(resolved.authError);
  const next = firstParam(resolved.next);
  const invite = firstParam(resolved.invite);
  const showDev = process.env.AUTH_DEV_BYPASS === "true";
  const apiBase = publicApiBaseUrl().replace(/\/$/, "");

  const queryParams = new URLSearchParams();
  if (invite) queryParams.set("invite", invite);
  if (next) queryParams.set("next", next);
  const querySuffix = queryParams.toString() ? `?${queryParams.toString()}` : "";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[var(--canvas)] px-6">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] px-8 py-10 shadow-lg">
        <a href="/">
          <BandDuderLogo className="mb-6 h-10 w-auto" />
        </a>
        <h1 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
          Sign in to BandDuder
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          Sign in to see your bands, upcoming shows, and assigned work.
        </p>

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

        {showDev ? (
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
      </div>
    </main>
  );
}
