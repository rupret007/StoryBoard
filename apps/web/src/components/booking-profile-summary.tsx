import { Badge, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import type { BookingProfileResponse } from "@/lib/types";

export function BookingProfileSummary({ initialProfile }: {
  initialProfile: BookingProfileResponse | null;
}) {
  const profile = initialProfile?.profile;
  const location = [profile?.homeCity, profile?.homeRegion].filter(Boolean).join(", ");
  const min = profile?.targetCapacityMin;
  const max = profile?.targetCapacityMax;
  let capacity = "";
  if (min != null && max != null) {
    capacity = `Capacity ${min}–${max}`;
  } else if (min != null) {
    capacity = `Capacity minimum ${min}`;
  } else if (max != null) {
    capacity = `Capacity maximum ${max}`;
  }
  const details = [location, profile?.genres.join(", "), capacity].filter(Boolean).join(" · ");

  return (
    <SurfaceCard id="booking-profile" className="scroll-mt-20" padding="sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">Booking profile</h2>
            <div role="status">
              <Badge variant={initialProfile?.ready ? "success" : "warning"}>
                {initialProfile ? (initialProfile.ready ? "Ready to book" : `Missing: ${initialProfile.missing.join(", ")}`) : "Profile unavailable"}
              </Badge>
            </div>
          </div>
          {details ? <p className="mt-1 break-words text-xs text-[var(--text-muted)]">{details}</p> : null}
        </div>
        <Link className="sb-btn-primary" href="/band#booking-profile">
          {initialProfile?.ready ? "Edit on Band profile" : "Add on Band profile"}
        </Link>
      </div>
    </SurfaceCard>
  );
}
