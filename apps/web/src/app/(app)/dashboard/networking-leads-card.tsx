import { Badge, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";

export type NetworkingLeadList = {
  suggestedCount: number;
  rows: {
    id: string;
    kind: string;
    name: string;
    reasons: string[];
    nextStep: { state: string };
  }[];
};

const kindLabel: Record<string, string> = {
  band: "Band", promoter: "Promoter", venue_staff: "Venue staff", scene: "Scene"
};

/**
 * Top people worth a note. The button opens Network to draft; this card never prepares or sends.
 */
export function NetworkingLeadsCard({ list, loadError }: { list: NetworkingLeadList | null; loadError: boolean }) {
  if (loadError) {
    return (
      <SurfaceCard>
        <section aria-labelledby="networking-leads-heading">
          <p className="sb-kicker">Networking</p>
          <h2 id="networking-leads-heading" className="text-lg font-semibold">Start a conversation</h2>
          <p role="alert" className="mt-2 text-sm text-rose-200">
            Start-a-conversation suggestions could not be loaded. Refresh to try again; a missing card is not an empty network.
          </p>
        </section>
      </SurfaceCard>
    );
  }
  if (!list || (list.rows.length === 0 && list.suggestedCount === 0)) return null;
  return (
    <SurfaceCard>
      <section aria-labelledby="networking-leads-heading">
        <p className="sb-kicker">Networking</p>
        <h2 id="networking-leads-heading" className="text-lg font-semibold">Start a conversation</h2>
        {list.rows.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            {list.suggestedCount} suggested {list.suggestedCount === 1 ? "band" : "bands"} from rooms you are working.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-[var(--border)]">
            {list.rows.slice(0, 3).map((row, index) => (
              <li key={row.id} className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 break-words font-semibold">{row.name}</span>
                    <Badge>{kindLabel[row.kind] ?? row.kind}</Badge>
                  </div>
                  {row.reasons[0] ? <p className="mt-1 text-sm text-[var(--text-secondary)]">{row.reasons[0]}</p> : null}
                </div>
                <Link
                  href={`/network#${row.id}`}
                  className={index === 0 ? "sb-btn-primary shrink-0" : "sb-btn-secondary shrink-0"}
                >
                  {row.nextStep.state === "nudge" ? "Draft nudge" : "Draft hello"}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href="/network" className="mt-2 inline-flex min-h-11 items-center text-sm text-[var(--accent)]">See your network</Link>
      </section>
    </SurfaceCard>
  );
}
