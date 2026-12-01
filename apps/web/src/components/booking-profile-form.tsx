"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import { Save } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { BookingProfileResponse } from "@/lib/types";

const fields = [
  { key: "homeCity", label: "Home city", type: "text" },
  { key: "homeRegion", label: "Region / state", type: "text" },
  { key: "homeCountry", label: "Country code", type: "text" },
  { key: "genres", label: "Genres (comma separated)", type: "text" },
  { key: "targetCapacityMin", label: "Capacity minimum", type: "number" },
  { key: "targetCapacityMax", label: "Capacity maximum", type: "number" },
  { key: "pressKitUrl", label: "Press kit URL (optional)", type: "url" },
  { key: "liveVideoUrl", label: "Live video URL (optional)", type: "url" }
] as const;

export function BookingProfileForm({
  initialProfile,
  artistId,
  linkToBand = false
}: {
  initialProfile: BookingProfileResponse | null;
  artistId: string | null;
  linkToBand?: boolean;
}) {
  const router = useRouter();
  const profile = initialProfile?.profile;
  const [form, setForm] = useState({
    homeCity: profile?.homeCity ?? "",
    homeRegion: profile?.homeRegion ?? "",
    homeCountry: profile?.homeCountry ?? "US",
    genres: profile?.genres.join(", ") ?? "",
    targetCapacityMin: profile?.targetCapacityMin?.toString() ?? "",
    targetCapacityMax: profile?.targetCapacityMax?.toString() ?? "",
    bookingPitch: profile?.bookingPitch ?? "",
    pressKitUrl: profile?.pressKitUrl ?? "",
    liveVideoUrl: profile?.liveVideoUrl ?? ""
  });
  const [saved, setSaved] = useState<{
    previousProfile: BookingProfileResponse | null;
    response: BookingProfileResponse;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readiness = saved?.previousProfile === initialProfile ? saved.response : initialProfile;
  const canEdit = Boolean(artistId && initialProfile);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await scopedApiFetch(artistId)<BookingProfileResponse>("/booking-profile", {
        method: "PUT",
        json: {
          homeCity: form.homeCity.trim() || null,
          homeRegion: form.homeRegion.trim() || null,
          homeCountry: form.homeCountry.trim() || null,
          genres: form.genres.split(",").map((genre) => genre.trim()).filter(Boolean),
          targetCapacityMin: form.targetCapacityMin ? Number(form.targetCapacityMin) : null,
          targetCapacityMax: form.targetCapacityMax ? Number(form.targetCapacityMax) : null,
          bookingPitch: form.bookingPitch.trim() || null,
          pressKitUrl: form.pressKitUrl.trim() || null,
          liveVideoUrl: form.liveVideoUrl.trim() || null
        }
      });
      setSaved({ previousProfile: initialProfile, response: updated });
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the booking profile.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Booking profile</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Save a draft any time. Complete the home market, genres, capacity, and pitch before converting leads or starting a campaign.
          </p>
          {linkToBand ? (
            <Link className="mt-2 inline-block text-sm text-[var(--accent)] underline" href="/band">
              Open Band profile
            </Link>
          ) : null}
        </div>
        <div role="status">
          <Badge variant={readiness?.ready ? "success" : "warning"}>
            {readiness ? (readiness.ready ? "Ready to book" : `Missing: ${readiness.missing.join(", ")}`) : "Profile unavailable"}
          </Badge>
        </div>
      </div>
      {initialProfile ? (
        <form onSubmit={(event) => void saveProfile(event)}>
          <fieldset disabled={!canEdit || busy} className="mt-4 grid min-w-0 gap-3 md:grid-cols-2">
            {fields.map(({ key, label, type }) => (
              <label key={key} className="block">
                <span className="sb-label">{label}</span>
                <input
                  type={type}
                  className="sb-input mt-1.5"
                  value={form[key]}
                  onChange={(event) => setForm({ ...form, [key]: event.target.value })}
                />
              </label>
            ))}
            <label className="block md:col-span-2">
              <span className="sb-label">Short booking pitch</span>
              <textarea
                className="sb-input mt-1.5 min-h-20"
                value={form.bookingPitch}
                onChange={(event) => setForm({ ...form, bookingPitch: event.target.value })}
                placeholder="Describe your sound, audience draw, and what makes you a good fit."
              />
            </label>
            {canEdit ? (
              <div className="md:col-span-2">
                <button className="sb-btn-secondary" type="submit">
                  <Save className="h-4 w-4" aria-hidden />{busy ? "Saving…" : "Save profile"}
                </button>
              </div>
            ) : null}
          </fieldset>
          {error ? <p role="alert" className="mt-2 text-sm text-red-300">{error}</p> : null}
          {saved && !error && !busy ? <p role="status" className="mt-2 text-sm">Profile saved.</p> : null}
        </form>
      ) : null}
    </SurfaceCard>
  );
}
