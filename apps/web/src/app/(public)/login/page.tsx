import type { Metadata } from "next";
import { BandDuderLogo } from "@/components/brand/BandDuderLogo";
import { LoginClient } from "./login-client";

export const metadata: Metadata = {
  title: "Sign in"
};

export default function LoginPage() {
  const showDev = process.env.AUTH_DEV_BYPASS === "true";
  const apiBase = process.env.NEXT_PUBLIC_API_URL || process.env.API_URL || "http://localhost:4000";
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
        <LoginClient apiBase={apiBase.replace(/\/$/, "")} showDevLogin={showDev} />
      </div>
    </main>
  );
}
