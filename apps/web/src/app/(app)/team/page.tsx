import { TeamClient } from "@/app/(app)/team/team-client";
import { EmptyState, PageHeader } from "@storyboard/ui";
import { ApiHttpError, serverApiFetch } from "@/lib/api-server";
import { BAND_SHOW_TIME_ZONE, nextBandShowTimeZone } from "@/lib/band-local-time";
import { UsersRound } from "lucide-react";
import Link from "next/link";

type AuthMeResponse = {
  operator: { id: string; email: string; name: string | null };
  memberships: {
    artistId: string;
    role: string;
    artistName: string;
  }[];
  currentArtistId: string | null;
};

type MemberRow = {
  id: string;
  operatorId: string;
  artistId: string;
  role: string;
  operator: { id: string; email: string; name: string | null };
};

type InviteRow = {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  createdAt: string;
  deliveredAt: string | null;
  deliveryChannel: string;
  deliveryLastError: string | null;
};

export default async function TeamPage() {
  let me: AuthMeResponse | null = null;
  try {
    me = await serverApiFetch<AuthMeResponse>("/auth/me", {
      cache: "no-store"
    });
  } catch {
    return (
      <div className="space-y-8">
        <PageHeader title="Team" description="Invite members and keep roles explicit." />
        <p role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
          Team could not verify your session. Refresh to try again.
        </p>
      </div>
    );
  }

  const activeArtistId =
    me.currentArtistId &&
    me.memberships.some((m) => m.artistId === me.currentArtistId)
      ? me.currentArtistId
      : me.memberships[0]?.artistId;

  if (!activeArtistId) {
    return (
      <div className="space-y-8">
        <PageHeader title="Team" description="Invite members and keep roles explicit." />
        <EmptyState
          title="No band on this account"
          description="Create or join a band before inviting members. A blank Team page is not the same as an empty roster."
          icon={<UsersRound className="h-6 w-6" />}
          action={<Link href="/" className="sb-btn-secondary">Back to BandDuder</Link>}
        />
      </div>
    );
  }

  const currentMembership = me.memberships.find(
    (m) => m.artistId === activeArtistId
  );
  const currentRole = currentMembership?.role;
  const isOwner = currentRole === "owner";
  const bandName = currentMembership?.artistName ?? "This band";

  let loadError = false;
  let members: MemberRow[] = [];
  let invites: InviteRow[] = [];
  let timeZone = BAND_SHOW_TIME_ZONE;
  // Unknown means unknown: Team only promises the Free workaround when the
  // band plan was actually read, so a failed plan lookup never claims Free.
  let planTier: "FREE" | "PRO" | null = null;

  if (isOwner) {
    const [membersResult, invitesResult, eventsResult, planResult] = await Promise.allSettled([
      serverApiFetch<MemberRow[]>(
        `/memberships?artistId=${encodeURIComponent(activeArtistId)}`,
        { cache: "no-store", artistId: activeArtistId }
      ),
      serverApiFetch<InviteRow[]>(
        `/memberships/invites?artistId=${encodeURIComponent(activeArtistId)}`,
        { cache: "no-store", artistId: activeArtistId }
      ),
      serverApiFetch<Array<{ type?: string | null; status?: string | null; startsAt?: string | null; timezone?: string | null }>>(
        "/events",
        { cache: "no-store", artistId: activeArtistId }
      ),
      serverApiFetch<{ tier?: string }>(
        "/plan",
        { cache: "no-store", artistId: activeArtistId }
      )
    ]);
    if (planResult.status === "fulfilled" && (planResult.value.tier === "FREE" || planResult.value.tier === "PRO")) {
      planTier = planResult.value.tier;
    }
    if (membersResult.status === "fulfilled") members = membersResult.value;
    else {
      loadError = true;
      if (!(membersResult.reason instanceof ApiHttpError)) throw membersResult.reason;
    }
    if (invitesResult.status === "fulfilled") invites = invitesResult.value;
    else {
      loadError = true;
      if (!(invitesResult.reason instanceof ApiHttpError)) throw invitesResult.reason;
    }
    if (eventsResult.status === "fulfilled") timeZone = nextBandShowTimeZone(eventsResult.value, new Date());
    else if (!(eventsResult.reason instanceof ApiHttpError)) throw eventsResult.reason;
  }

  return (
    <TeamClient
      key={activeArtistId}
      artistId={activeArtistId}
      selectedBandName={bandName}
      isOwner={isOwner}
      planTier={planTier}
      loadError={loadError}
      initialMembers={members}
      initialInvites={invites}
      currentOperatorId={me.operator.id}
      timeZone={timeZone}
    />
  );
}
