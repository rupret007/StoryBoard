import { SurfaceCard } from "@storyboard/ui";

export default function Loading() {
  return (
    <div role="status" className="space-y-5">
      <span className="sr-only">Loading band workspace</span>
      <div aria-hidden className="space-y-5 motion-safe:animate-pulse">
        <div className="h-9 w-1/3 rounded-lg bg-[var(--surface-2)]" />
        {[3, 2].map((rows) => (
          <SurfaceCard key={rows} className="space-y-4">
            <div className="h-5 w-2/5 rounded-md bg-[var(--surface-3)]" />
            {Array.from({ length: rows }, (_, index) => (
              <div key={index} className="h-11 rounded-lg bg-[var(--surface-2)]" />
            ))}
          </SurfaceCard>
        ))}
      </div>
    </div>
  );
}
