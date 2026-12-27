import { BOOKING_SETUP_HREF } from "@storyboard/shared";
import { PageHeader } from "@storyboard/ui";
import Link from "next/link";
import { BookingProfileForm } from "@/components/booking-profile-form";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { BookingProfileResponse } from "@/lib/types";
import { BandMembers, type RosterMember } from "./band-members";
import { BandRulesCard, type BandRulesView } from "./band-rules-card";

export default async function BandPage({ searchParams }: {
  searchParams?: Promise<{ from?: string | string[] }>;
} = {}) {
  const firstRun = (await searchParams)?.from === "first-run";
  const access = await serverBandAccess().catch(() => null);
  const [profile, members, bandRules] = access
    ? await Promise.all([
        serverApiFetch<BookingProfileResponse>("/booking-profile", {
          cache: "no-store", artistId: access.artistId
        }).catch(() => null),
        serverApiFetch<RosterMember[]>("/manager/members", {
          cache: "no-store", artistId: access.artistId
        }).catch(() => null),
        serverApiFetch<BandRulesView>("/band-rules", {
          cache: "no-store", artistId: access.artistId
        }).catch(() => null)
      ])
    : [null, null, null];
  const editorArtistId = access?.canManage ? access.artistId : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Band profile"
        description="Set up your booking details and the people who play in your band."
        actions={access ? <Link href="/band/epk" className="sb-btn-secondary">Preview press kit</Link> : null}
      />
      {access ? (
        <>
          {access.accessState === "read_only" ? (
            <p className="text-sm text-[var(--text-muted)]">
              You have read-only access. An owner or member can update this profile and roster.
            </p>
          ) : null}
          <BookingProfileForm key={access.artistId} artistId={editorArtistId} initialProfile={profile} />
          <BandRulesCard key={`rules-${access.artistId}`} artistId={access.artistId} canManage={access.canManage} isOwner={access.isOwner} initial={bandRules} />
          {firstRun && access.isOwner ? <Link href={BOOKING_SETUP_HREF} className="sb-btn-secondary">Back to Get started</Link> : null}
          <BandMembers
            key={`members-${access.artistId}`}
            artistId={editorArtistId}
            initialMembers={members?.map(({ id, name, roles, instruments, active, updatedAt }) => ({ id, name, roles, instruments, active, updatedAt })) ?? null}
          />
        </>
      ) : (
        <p role="alert" className="text-sm text-amber-200">Your band access could not be verified. Reload this page to try again.</p>
      )}
    </div>
  );
}
