import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";

/**
 * Home's first word for an owner who comes back to requests nobody has decided.
 * The count comes from the same attention read Today uses, so it is never a
 * second source of truth. It only says that something waits and where to open it.
 */
export function ApprovalsWaitingCard({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <SurfaceCard
      elevated
      padding="sm"
      className="border-l-4 border-l-[var(--accent)]"
    >
      <section aria-labelledby="approvals-waiting-heading" data-testid="approvals-waiting">
        <h2 id="approvals-waiting-heading" className="text-lg font-semibold text-[var(--text-primary)]">
          {count === 1 ? "1 request is waiting for you" : `${count} requests are waiting for you`}
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
          Nothing has been sent. Open each one to approve it or turn it down.
        </p>
        <Link href="/approvals#pending-decisions" className="sb-btn-primary mt-3 w-full sm:w-auto">
          Review approvals
        </Link>
      </section>
    </SurfaceCard>
  );
}
