import { bookingSendLabel } from "@/lib/booking-send-label";
import { sampleRecordReason } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { SampleDataBadge } from "@/components/provenance-badge";
import type { BookingCampaign, BookingCampaignRecipient } from "@/lib/types";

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
  replied: "They replied",
  declined: "They passed",
  booked: "Booked"
};

const rowLink = "flex min-h-11 min-w-0 flex-col justify-center py-2 wrap-anywhere hover:text-[var(--accent)]";

type Stamped = { createdAt?: string | null; updatedAt?: string | null; manualSendReportedAt?: string | null };
export type PitchedCampaign = Pick<BookingCampaign, "id" | "name"> & Stamped & {
  recipients?: Array<Pick<BookingCampaignRecipient, "id" | "status" | "sendEvidence"> & Stamped & {
    prospect?: { name: string; city: string; notes?: string | null; websiteUrl?: string | null } | null;
    contact?: { fullName: string; email?: string | null } | null;
  }>;
};

function recordedAt(row: object, key: "createdAt" | "updatedAt" | "manualSendReportedAt") {
  const value = (row as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
}

export type PitchedRow = {
  id: string;
  name: string;
  place: string;
  status: string;
  campaign: string;
  href: string;
  recency: number;
  /** Why this pitch is seeded sample data, or null for a real pitch. */
  sampleReason: string | null;
};

function stamp(value: string | null | undefined) {
  if (!value) return 0;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

/** Newest pitch first. A missing band is null, not an empty list. */
export function whoWePitchedRows(campaigns: PitchedCampaign[] | null, artistSlug: string | null = null): PitchedRow[] {
  const rows = (campaigns ?? []).flatMap((campaign) => {
    const campaignRecency = Math.max(stamp(recordedAt(campaign, "updatedAt")), stamp(recordedAt(campaign, "createdAt")));
    return (campaign.recipients ?? [])
      .filter((recipient) => pitchedStatus.has(recipient.status))
      .map((recipient) => ({
        id: `${campaign.id}:${recipient.id}`,
        name: recipient.prospect?.name?.trim() || recipient.contact?.fullName?.trim() || "Venue",
        place: recipient.prospect?.city?.trim() || "",
        status: recipient.status === "sent" ? bookingSendLabel(recipient.sendEvidence)
          : recipient.status === "drafted" && recipient.manualSendReportedAt ? "Manual send reported"
          : statusLabel[recipient.status] ?? "Check campaign",
        campaign: campaign.name,
        href: `/booking?tab=campaigns#campaign-recipient-${encodeURIComponent(recipient.id)}`,
        sampleReason: sampleRecordReason({
          recipientId: recipient.id, notes: recipient.prospect?.notes ?? null, website: recipient.prospect?.websiteUrl ?? null,
          email: recipient.contact?.email ?? null, artistSlug
        }),
        recency: Math.max(
          stamp(recordedAt(recipient, "updatedAt")),
          stamp(recordedAt(recipient, "createdAt")),
          stamp(recordedAt(recipient, "manualSendReportedAt")),
          campaignRecency
        )
      }));
  });
  rows.sort((left, right) => right.recency - left.recency || left.name.localeCompare(right.name));
  return rows.slice(0, 5);
}

export function WhoWePitched({
  campaigns,
  loadError,
  bandKnown = true,
  artistSlug = null
}: {
  campaigns: PitchedCampaign[] | null;
  loadError: boolean;
  bandKnown?: boolean;
  artistSlug?: string | null;
}) {
  const rows = whoWePitchedRows(campaigns, artistSlug);
  return (
    <section aria-labelledby="who-we-pitched-heading">
      <SurfaceCard>
        <h2 id="who-we-pitched-heading" className="text-lg font-semibold">Who we pitched</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">Recent pitch activity, including drafts and tests. Open a venue to check its campaign.</p>
        {loadError ? (
          <p role="alert" className="mt-2 text-sm text-amber-100">
            Pitches could not be loaded. Refresh to try again; a missing list is not a quiet week.
          </p>
        ) : !bandKnown ? (
          <p role="alert" className="mt-2 text-sm text-amber-100">
            Which band is open could not be checked. Refresh to see who you pitched.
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
                  <span className="text-[var(--text-secondary)]">{row.status} · Campaign: {row.campaign}</span>
                </Link>
                {row.sampleReason ? <SampleDataBadge reason={row.sampleReason} /> : null}
              </li>
            ))}
          </ul>
        )}
      </SurfaceCard>
    </section>
  );
}
