import { BandDuderLogo } from "@/components/brand/BandDuderLogo";

export function LandingHeader() {
  return (
    <header className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--canvas)]/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
        <a href="/" aria-label="BandDuder home">
          <BandDuderLogo className="h-8 w-auto" />
        </a>
        <a href="/login" className="sb-btn-secondary min-h-11 text-sm">
          Sign in
        </a>
      </div>
    </header>
  );
}
