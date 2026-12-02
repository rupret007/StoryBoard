export type SetupStepId = "profile" | "booking_profile" | "venues" | "press_kit" | "templates" | "first_campaign";

export type SetupStatus = {
  artistId: string;
  completed: number;
  total: number;
  nextStepId: SetupStepId | null;
  steps: {
    id: SetupStepId;
    title: string;
    done: boolean;
    detail: string;
    href: string;
  }[];
};

export const FIRST_RUN_PITCH_HREF = "/booking-campaigns?from=first-run#new-campaign";
const BOOKING_PREFERENCES_HREF = "/booking-agent?tab=settings&from=first-run#booking-preferences";

function summarize(artistId: string, steps: SetupStatus["steps"]): SetupStatus {
  return {
    artistId,
    steps,
    total: steps.length,
    completed: steps.filter((step) => step.done).length,
    nextStepId: steps.find((step) => !step.done)?.id ?? null
  };
}

export function buildFirstRunChecklist(input: {
  artistId: string;
  bandName: string;
  bookingProfile: {
    homeCity: string | null;
    homeRegion: string | null;
    genres: string[];
    targetCapacityMin: number | null;
    targetCapacityMax: number | null;
    bookingPitch: string | null;
  } | null;
  bookingPreferences: { minFeeMinor: number | null; blackoutDates: unknown } | null;
  hasVenueOrLead: boolean;
  hasPitchTemplate: boolean;
  hasDraftCampaign: boolean;
}): SetupStatus {
  const { bookingProfile: profile, bookingPreferences: preferences } = input;
  const hasBasics = Boolean(input.bandName.trim() && profile?.bookingPitch?.trim());
  const hasMarket = Boolean(profile?.homeCity?.trim() && profile.homeRegion?.trim() &&
    profile.genres.some((genre) => genre.trim()) &&
    profile.targetCapacityMin != null && profile.targetCapacityMax != null);
  const hasPreferences = preferences?.minFeeMinor != null && Array.isArray(preferences.blackoutDates);

  return summarize(input.artistId, [
    {
      id: "profile",
      title: "Add band basics",
      done: hasBasics,
      detail: hasBasics ? "Your band name and short introduction are saved." : "Write a short booking pitch that introduces your band.",
      href: "/band?from=first-run#booking-intro"
    },
    {
      id: "booking_profile",
      title: "Set up your booking profile",
      done: hasMarket && hasPreferences,
      detail: !hasMarket
        ? "Save your city, region, genres, and the size of venues you want to play."
        : !hasPreferences
          ? "Save a minimum fee and any dates your band cannot play."
          : "Your target area, genres, venue size, fee, and availability are set.",
      href: hasMarket && !hasPreferences ? BOOKING_PREFERENCES_HREF : "/band?from=first-run#booking-profile"
    },
    {
      id: "venues",
      title: "Add a venue or lead",
      done: input.hasVenueOrLead,
      detail: input.hasVenueOrLead ? "You have a venue or lead to consider for your first pitch." : "Add a venue you’d like to play or import a list from a CSV file.",
      href: "/venues?from=first-run#add-venue"
    },
    {
      id: "press_kit",
      title: "Review your press kit",
      done: false,
      detail: "Check how your band’s introduction, details, and any media links look together.",
      href: "/band/epk?from=first-run"
    },
    {
      id: "templates",
      title: "Review your pitch template",
      done: input.hasPitchTemplate,
      detail: input.hasPitchTemplate ? "A first-pitch template is saved and ready to reuse." : "Read the sample pitch and save a version you’d like to start from.",
      href: "/booking-campaigns?from=first-run-template#first-pitch-template"
    },
    {
      id: "first_campaign",
      title: "Create your first pitch draft",
      done: input.hasDraftCampaign,
      detail: input.hasDraftCampaign ? "Your first pitch is saved in Pitch campaigns." : "Use your saved template to write and save your first pitch.",
      href: FIRST_RUN_PITCH_HREF
    }
  ]);
}

export function applyFirstRunPressKitReview(status: SetupStatus, reviewed: boolean): SetupStatus {
  if (!reviewed) return status;
  return summarize(status.artistId, status.steps.map((step) => step.id === "press_kit"
    ? { ...step, done: true, detail: "You reviewed the press kit on this browser." }
    : step));
}

export function getFirstRunCardStep(status: SetupStatus, role: string) {
  if (role !== "owner" || status.steps.some((step) => step.id === "first_campaign" && step.done)) return null;
  return status.steps.find((step) => step.id === status.nextStepId) ?? null;
}
