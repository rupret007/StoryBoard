"use client";

import { defaultPreferredShowDays, operatorActionErrorMessage } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { BookingProfileResponse } from "@/lib/types";

const basics = [
  { key: "homeCity", label: "Home city", type: "text" },
  { key: "genres", label: "Genres (comma separated)", type: "text", placeholder: "Indie rock, folk" },
  { key: "targetCapacityMin", label: "Venue capacity minimum", type: "number", min: 1, max: 1_000_000 },
  { key: "targetCapacityMax", label: "Venue capacity maximum", type: "number", min: 1, max: 1_000_000 }
] as const;

const showDetails = [
  { key: "typicalDraw", label: "Typical draw (people)", type: "number", min: 0, max: 100_000 },
  { key: "showSwapMarket", label: "City for show swaps", type: "text", placeholder: "Where you can host another band" },
  { key: "setLengthMinutes", label: "Set length (minutes)", type: "number", min: 1, max: 1440 },
  { key: "changeoverMinutes", label: "Time to change bands (minutes)", type: "number", min: 0, max: 1440 },
  { key: "homeRegion", label: "State or region", type: "text" },
  { key: "homeCountry", label: "Country code", type: "text", placeholder: "US" }
] as const;

const links = [
  { key: "activePromoTitle", label: "Featured song or video", type: "text", placeholder: "Live at River Hall" },
  { key: "activePromoUrl", label: "Featured link", type: "url", placeholder: "https://" },
  { key: "pressKitUrl", label: "Press kit link", type: "url" },
  { key: "liveVideoUrl", label: "Live video link", type: "url" }
] as const;

const missingLabels: Record<string, string> = {
  "home market": "your home city",
  "at least one genre": "a genre",
  "target capacity range": "minimum and maximum venue capacity",
  "booking pitch": "a short booking pitch"
};
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type InputKey = (typeof basics | typeof showDetails | typeof links)[number]["key"];
type ProfileField = InputKey | "bookingPitch" | "customNotes";
type Field = {
  key: InputKey;
  label: string;
  type: "text" | "number" | "url";
  min?: number;
  max?: number;
  placeholder?: string;
};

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
  const [voiceDraft, setVoiceDraft] = useState<Partial<Record<"concise" | "plainEnglish", boolean>>>({});
  const voice = { concise: true, plainEnglish: true, noEmDashes: true, ...profile?.outreachWritingRules, ...voiceDraft };
  const defaults = {
    customNotes: profile?.outreachWritingRules?.customNotes ?? "",
    activePromoTitle: profile?.activePromoTitle?.toString() ?? "",
    activePromoUrl: profile?.activePromoUrl?.toString() ?? "",
    showSwapMarket: profile?.showSwapMarket?.toString() ?? "",
    setLengthMinutes: profile?.setLengthMinutes?.toString() ?? "",
    changeoverMinutes: profile?.changeoverMinutes?.toString() ?? "",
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

  const edited = Object.keys(draft).length > 0 || draftNights !== null || Object.keys(voiceDraft).length > 0;
  const missing = new Intl.ListFormat("en-US").format(readiness?.missing.map((item) => missingLabels[item] ?? item) ?? []);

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
    if (Boolean(form.targetCapacityMin) !== Boolean(form.targetCapacityMax)) {
      setError("Enter both venue capacities or leave both blank.");
      return;
    }
    if (Number(form.targetCapacityMin) > Number(form.targetCapacityMax)) {
      setError("The maximum venue capacity must be at least the minimum.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await scopedApiFetch(artistId)<BookingProfileResponse>("/booking-profile", {
        method: "PUT",
        json: {
          outreachWritingRules: { ...voice, customNotes: form.customNotes || undefined },
          activePromoTitle: form.activePromoTitle ? form.activePromoTitle : null,
          activePromoUrl: form.activePromoUrl ? form.activePromoUrl : null,
          showSwapMarket: form.showSwapMarket ? form.showSwapMarket : null,
          setLengthMinutes: form.setLengthMinutes ? Number(form.setLengthMinutes) : null,
          changeoverMinutes: form.changeoverMinutes ? Number(form.changeoverMinutes) : null,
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
      setVoiceDraft({});
      setDraftNights(null);
      router.refresh();
    } catch (caught) {
      setError(operatorActionErrorMessage(caught, "Could not save your profile. Check the fields and links, then try again."));
    } finally {
      setBusy(false);
    }
  }

  function field({ key, label, type, min, max, placeholder }: Field) {
    return (
      <label key={key} className="block min-w-0">
        <span className="sb-label">{label}</span>
        <input
          type={type}
          min={min}
          max={max}
          placeholder={placeholder}
          className="sb-input mt-1.5 min-w-0"
          value={form[key]}
          onChange={(event) => changeField(key, event.target.value)}
        />
      </label>
    );
  }

  return (
    <SurfaceCard id="booking-profile" className="min-w-0 scroll-mt-20 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Booking profile</h2>
        <div role="status">
          <Badge variant={readiness?.ready ? "success" : "warning"}>
            {readiness ? (readiness.ready ? "Ready to book" : "Incomplete") : "Profile unavailable"}
          </Badge>
        </div>
      </div>
      {initialProfile ? (
        <form onSubmit={(event) => void saveProfile(event)}>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            {missing ? `To finish your profile, add ${missing}.` : "Your band details help match venues and personalize pitch drafts."}
          </p>
          <fieldset disabled={!canEdit || busy} className="mt-5 min-w-0 space-y-5">
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              {basics.map(field)}
              <label id="booking-intro" className="block min-w-0 scroll-mt-20 sm:col-span-2">
                <span className="sb-label">Short booking pitch</span>
                <textarea
                  className="sb-input mt-1.5 min-h-24"
                  maxLength={4000}
                  value={form.bookingPitch}
                  onChange={(event) => changeField("bookingPitch", event.target.value)}
                  placeholder="What do you sound like, and who comes to your shows?"
                />
              </label>
            </div>
            <fieldset className="min-w-0">
              <legend className="sb-label">Nights you want to play</legend>
              <div className="mt-1 grid grid-cols-2 gap-x-2 sm:grid-cols-4">
                {weekdays.map((name, day) => (
                  <label key={name} htmlFor={`${nightsId}-${day}`} className="flex min-h-11 items-center gap-2 text-sm">
                    <input id={`${nightsId}-${day}`} type="checkbox" checked={nights.includes(day)}
                      onChange={(event) => setDraftNights(event.target.checked
                        ? [...nights, day].sort((a, b) => a - b)
                        : nights.filter((night) => night !== day))} />
                    {name}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="space-y-4 border-t border-[var(--border-strong)] pt-5">
              <h3 className="text-sm font-semibold">Show details (optional)</h3>
              <div className="grid min-w-0 gap-4 sm:grid-cols-2">{showDetails.map(field)}</div>
            </div>
            <details className="border-t border-[var(--border-strong)] pt-2 text-sm">
              <summary className="min-h-11 cursor-pointer content-center font-semibold">Music and press links (optional)</summary>
              <p className="mb-4 text-[var(--text-secondary)]">
                Pitch suggestions use your featured link first, then your live video or press kit.
              </p>
              <div className="grid min-w-0 gap-4 sm:grid-cols-2">{links.map(field)}</div>
            </details>
            <details className="border-t border-[var(--border-strong)] pt-2 text-sm">
              <summary className="min-h-11 cursor-pointer content-center font-semibold">Pitch style and review notes</summary>
              <p className="text-[var(--text-secondary)]">These choices apply to suggested pitch drafts. Nothing is sent automatically.</p>
              <div className="my-2 flex flex-wrap gap-x-5">
                <label className="flex min-h-11 items-center gap-2">
                  <input type="checkbox" name="concise" checked={voice.concise}
                    onChange={(event) => setVoiceDraft({ ...voiceDraft, concise: event.target.checked })} />
                  Keep it short and skip the booking pitch
                </label>
                <label className="flex min-h-11 items-center gap-2">
                  <input type="checkbox" name="plainEnglish" checked={voice.plainEnglish}
                    onChange={(event) => setVoiceDraft({ ...voiceDraft, plainEnglish: event.target.checked })} />
                  Sign off with a simple “Thanks!”
                </label>
              </div>
              <label className="block">
                <span className="sb-label">Notes for draft review</span>
                <textarea className="sb-input mt-1.5" name="customNotes" maxLength={1000} value={form.customNotes}
                  placeholder="Reminders for your band only. These stay out of the pitch."
                  onChange={(event) => changeField("customNotes", event.target.value)} />
              </label>
            </details>
            {canEdit && (
              <button className="sb-btn-primary w-full sm:w-auto" type="submit">
                <Save className="h-4 w-4" aria-hidden />{busy ? "Saving..." : "Save profile"}
              </button>
            )}
          </fieldset>
          {error && <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p>}
          {saved && !edited && !error && !busy && <p role="status" className="mt-3 text-sm">Profile saved.</p>}
        </form>
      ) : <p role="alert" className="mt-2 text-sm">Refresh the page to load your booking profile.</p>}
    </SurfaceCard>
  );
}
