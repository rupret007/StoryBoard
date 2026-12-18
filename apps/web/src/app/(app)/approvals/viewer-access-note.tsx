export function ViewerAccessNote() {
  return (
    <p data-testid="approvals-viewer-note" className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-4 py-3 text-sm leading-relaxed text-[var(--text-secondary)]">
      You have view-only access. You can read what is waiting. A member or owner can approve it.
    </p>
  );
}
