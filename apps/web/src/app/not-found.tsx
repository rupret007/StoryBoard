import { BandDuderLogo } from "@/components/brand/BandDuderLogo";

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[var(--canvas)] px-6 text-center">
      <BandDuderLogo className="mb-8 h-10 w-auto" />
      <h1 className="text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
        This page isn&apos;t here
      </h1>
      <p className="mt-3 text-sm text-[var(--text-secondary)]">
        The page you&apos;re looking for doesn&apos;t exist or has moved.
      </p>
      <div className="mt-8 flex gap-4">
        <a href="/" className="sb-btn-primary">
          Home
        </a>
        <a href="/login" className="sb-btn-secondary">
          Sign in
        </a>
      </div>
    </main>
  );
}
