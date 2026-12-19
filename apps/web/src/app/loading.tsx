import { BandDuderLogo } from "@/components/brand/BandDuderLogo";

export default function Loading() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--canvas)] px-6" role="status">
      <BandDuderLogo compact />
      <p className="text-sm text-[var(--text-secondary)]">Loading BandDuder</p>
    </main>
  );
}
