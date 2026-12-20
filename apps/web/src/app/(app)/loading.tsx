import { SurfaceCard } from "@storyboard/ui";

export default function Loading() {
  return (
    <div role="status" className="space-y-5">
      <span className="sr-only">Loading band workspace</span>
      <div aria-hidden className="space-y-5 motion-safe:animate-pulse">
        <div className="space-y-3 border-b border-[var(--border)] pb-8">
          <div className="h-3 w-24 rounded-md bg-[var(--surface-2)]" />
          <div className="h-9 w-1/3 rounded-lg bg-[var(--surface-2)]" />
          <div className="h-5 w-3/4 rounded-md bg-[var(--surface-2)]" />
        </div>
        <SurfaceCard className="space-y-4">
          <div className="h-6 w-2/5 rounded-md bg-[var(--surface-3)]" />
          <div className="grid grid-cols-3 gap-3">
            {[1, 2, 3].map((key) => <div key={key} className="h-16 rounded-lg bg-[var(--surface-2)]" />)}
          </div>
          <div className="h-11 w-full rounded-lg bg-[var(--surface-2)]" />
        </SurfaceCard>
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
