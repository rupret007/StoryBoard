export type VenueChange = { previous: string | null; current: string | null };

export function VenueWarning({ change }: { change: VenueChange }) {
  const { previous, current } = change;
  return (
    <p role="status" className="mt-2 text-sm text-[var(--warning)] wrap-anywhere">
      <strong>Venue changed</strong>{previous && <> from {previous}</>}{current ? <> to {current}.</> : ". No venue is listed now."}{" "}
      Check the caption before sharing.
    </p>
  );
}
