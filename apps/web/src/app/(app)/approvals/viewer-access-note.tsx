export function ViewerAccessNote() {
  return (
    <p data-testid="approvals-viewer-note" className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-4 py-3 text-sm leading-relaxed text-[var(--text-secondary)]">
      As a Bandmate, you have view-only access. Only an Admin can approve social posts. An Admin or Manager can approve booking requests.
    </p>
  );
}
