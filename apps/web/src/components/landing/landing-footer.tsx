import { BRAND_NAME, BRAND_TAGLINE } from "@/lib/public-brand";

export function LandingFooter() {
  return (
    <footer className="border-t border-[var(--border)] bg-[var(--canvas)]">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <p className="text-sm font-semibold text-[var(--text-primary)]">{BRAND_NAME}</p>
        <p className="mt-1 text-xs text-[var(--text-muted)]">{BRAND_TAGLINE}</p>
        <div className="mt-4 flex gap-6 text-sm text-[var(--text-muted)]">
          <a href="/login" className="hover:text-[var(--text-primary)]">Sign in</a>
          <a href="/privacy" className="hover:text-[var(--text-primary)]">Privacy</a>
          <a href="/terms" className="hover:text-[var(--text-primary)]">Terms</a>
        </div>
      </div>
    </footer>
  );
}
