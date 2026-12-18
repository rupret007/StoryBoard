import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import type { BookingCampaign } from "@/lib/types";

const pitchedStatus = new Set([
  "approval_requested",
  "drafted",
  "sent",
  "replied",
  "declined",
  "booked"
]);

const statusLabel: Record<string, string> = {
  approval_requested: "Waiting for approval",
  drafted: "Draft saved",
  sent: "Pitched",
  replied: "They replied",
  declined: "They passed",
  booked: "Booked"
};

const rowLink = "flex min-h-11 min-w-0 flex-col justify-center py-2 wrap-anywhere hover:text-[var(--accent)]";

export function WhoWePitched({
  campaigns,
  loadError
}: {
  campaigns: BookingCampaign[] | null;
  loadError: boolean;
}) {
  const rows = (campaigns ?? []).flatMap((campaign) =>
    (campaign.recipients ?? [])
      .filter((recipient) => pitchedStatus.has(recipient.status))
      .map((recipient) => ({
        id: `${campaign.id}:${recipient.id}`,
        name: recipient.prospect?.name?.trim() || recipient.contact?.fullName?.trim() || "Venue",
        place: recipient.prospect?.city?.trim() || "",
        status: statusLabel[recipient.status] ?? "Pitched",
        campaign: campaign.name,
        href: `/booking-campaigns#campaign-${encodeURIComponent(campaign.id)}`
      }))
  ).slice(0, 5);

  return (
    <section aria-labelledby="who-we-pitched-heading">
      <SurfaceCard>
        <h2 id="who-we-pitched-heading" className="text-lg font-semibold">Who we pitched</h2>
        {loadError ? (
          <p role="alert" className="mt-2 text-sm text-amber-100">
            Pitches could not be loaded. Refresh to try again; a missing list is not a quiet week.
          </p>
        ) : rows.length === 0 ? (
          <div className="mt-2">
            <p className="text-sm text-[var(--text-secondary)]">No pitches yet.</p>
            <Link href="/booking-campaigns" className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] hover:text-[var(--accent-hover)]">
              Open pitch campaigns
            </Link>
          </div>
        ) : (
          <ul className="mt-2 divide-y divide-[var(--border)] text-sm">
            {rows.map((row) => (
              <li key={row.id}>
                <Link href={row.href} className={rowLink}>
                  <span className="font-medium">{row.name}{row.place ? ` · ${row.place}` : ""}</span>
                  <span className="text-[var(--text-secondary)]">{row.status} · {row.campaign}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </SurfaceCard>
    </section>
  );
}
