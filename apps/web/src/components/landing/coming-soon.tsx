export function ComingSoon() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      <span className="sb-kicker">Coming soon</span>
      <h2 className="mt-2 text-lg font-semibold text-[var(--text-primary)]">
        On the way
      </h2>
      <ul className="mt-4 space-y-2">
        <li className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
          <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--secondary)]" />
          Fan email updates (today: export your fan list)
        </li>
        <li className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
          <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--secondary)]" />
          Self-serve setup for any band
        </li>
      </ul>
    </section>
  );
}
