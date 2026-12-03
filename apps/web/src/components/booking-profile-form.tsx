"use client";

import { defaultPreferredShowDays } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { Save } from "lucide-react";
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
  { key: "typicalDraw", label: "Typical draw (people)", type: "number" },
  { key: "pressKitUrl", label: "Press kit URL (optional)", type: "url" },
  { key: "liveVideoUrl", label: "Live video URL (optional)", type: "url" }
] as const;
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type ProfileField = (typeof fields)[number]["key"] | "bookingPitch";

export function BookingProfileForm({
  initialProfile,
  artistId
}: {
  initialProfile: BookingProfileResponse | null;
  artistId: string | null;
}) {
  const router = useRouter();
  // One booking profile form renders per page (/band), so a fixed id prefix is unique.
  const nightsId = "booking-profile-night";
  const [draft, setDraft] = useState<Partial<Record<ProfileField, string>>>({});
  const [draftNights, setDraftNights] = useState<number[] | null>(null);
  const [saved, setSaved] = useState<{
    previousProfile: BookingProfileResponse | null;
    response: BookingProfileResponse;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readiness = saved?.previousProfile === initialProfile ? saved.response : initialProfile;
  const profile = readiness?.profile;
  const defaults = {
    homeCity: profile?.homeCity ?? "",
    homeRegion: profile?.homeRegion ?? "",
    homeCountry: profile?.homeCountry ?? "US",
    genres: profile?.genres.join(", ") ?? "",
    targetCapacityMin: profile?.targetCapacityMin?.toString() ?? "",
    targetCapacityMax: profile?.targetCapacityMax?.toString() ?? "",
    typicalDraw: profile?.typicalDraw?.toString() ?? "",
    bookingPitch: profile?.bookingPitch ?? "",
    pressKitUrl: profile?.pressKitUrl ?? "",
    liveVideoUrl: profile?.liveVideoUrl ?? ""
  };
  const form = { ...defaults, ...draft };
  const nights: readonly number[] = draftNights ?? profile?.preferredShowDays ?? defaultPreferredShowDays;
  const canEdit = Boolean(artistId && initialProfile);

  function changeField(key: ProfileField, value: string) {
    setDraft((current) => {
      const next = { ...current, [key]: value };
      if (value === defaults[key]) delete next[key];
      return next;
    });
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await scopedApiFetch(artistId)<BookingProfileResponse>("/booking-profile", {
        method: "PUT",
        json: {
          homeCity: form.homeCity || null,
          homeRegion: form.homeRegion || null,
          homeCountry: form.homeCountry || null,
          genres: form.genres.split(",").map((genre) => genre.trim()).filter(Boolean),
          targetCapacityMin: form.targetCapacityMin ? Number(form.targetCapacityMin) : null,
          targetCapacityMax: form.targetCapacityMax ? Number(form.targetCapacityMax) : null,
          typicalDraw: form.typicalDraw ? Number(form.typicalDraw) : null,
          preferredShowDays: [...nights],
          bookingPitch: form.bookingPitch || null,
          pressKitUrl: form.pressKitUrl || null,
          liveVideoUrl: form.liveVideoUrl || null
        }
      });
      setSaved({ previousProfile: initialProfile, response: updated });
      setDraft({});
      setDraftNights(null);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the booking profile.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard id="booking-profile" className="scroll-mt-20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Booking profile</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Add your home city, genres, venue size, and a short pitch before starting a pitch draft.
          </p>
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
                  min={key === "typicalDraw" ? 0 : undefined}
                  max={key === "typicalDraw" ? 100_000 : undefined}
                  className="sb-input mt-1.5"
                  value={form[key]}
                  onChange={(event) => changeField(key, event.target.value)}
                />
              </label>
            ))}
            <fieldset className="md:col-span-2">
              <legend className="sb-label">Nights you want to play</legend>
              <div className="grid sm:grid-cols-2">
                {weekdays.map((name, day) => (
                  <label key={name} htmlFor={`${nightsId}-${day}`} className="flex min-h-[44px] items-center gap-2 text-sm">
                    <input id={`${nightsId}-${day}`} type="checkbox" checked={nights.includes(day)}
                      onChange={(event) => setDraftNights(event.target.checked
                        ? [...nights, day].sort((a, b) => a - b)
                        : nights.filter((night) => night !== day))} />
                    {name}
                  </label>
                ))}
              </div>
            </fieldset>
            <label id="booking-intro" className="block scroll-mt-20 md:col-span-2">
              <span className="sb-label">Short booking pitch</span>
              <textarea
                className="sb-input mt-1.5 min-h-20"
                value={form.bookingPitch}
                onChange={(event) => changeField("bookingPitch", event.target.value)}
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
