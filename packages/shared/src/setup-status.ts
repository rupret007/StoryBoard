export type SetupStepId = "profile" | "booking_profile" | "venues" | "press_kit" | "templates" | "first_campaign";

export type SetupStatus = {
  artistId: string;
  completed: number;
  total: number;
  nextStepId: SetupStepId | null;
  /** Any show ever added, whatever became of it. */
  hasShow: boolean;
  /** A show still ahead, or with no date yet, that is not finished or cancelled. */
  hasShowAhead: boolean;
  /** Any post, drafted or sent. */
  hasPost: boolean;
  steps: {
    id: SetupStepId;
    title: string;
    done: boolean;
    detail: string;
    href: string;
  }[];
};

/** The page itself. Its older /booking-campaigns address redirects, and a redirect after a tap drops the fragment. */
export const FIRST_RUN_PITCH_HREF = "/booking?tab=campaigns&from=first-run#new-campaign";
/** The booking steps, for someone who chose to fill open dates. Plain /setup asks what they want first. */
export const BOOKING_SETUP_HREF = "/setup?goal=dates";
const BOOKING_PREFERENCES_HREF = "/booking-agent?tab=settings&from=first-run#booking-preferences";

function summarize(facts: Pick<SetupStatus, "artistId" | "hasShow" | "hasShowAhead" | "hasPost">, steps: SetupStatus["steps"]): SetupStatus {
  return {
    artistId: facts.artistId,
    hasShow: facts.hasShow,
    hasShowAhead: facts.hasShowAhead,
    hasPost: facts.hasPost,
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
  hasShow: boolean;
  hasShowAhead: boolean;
  hasPost: boolean;
}): SetupStatus {
  const { bookingProfile: profile, bookingPreferences: preferences } = input;
  const hasBasics = Boolean(input.bandName.trim() && profile?.bookingPitch?.trim());
  const hasMarket = Boolean(profile?.homeCity?.trim() && profile.homeRegion?.trim() &&
    profile.genres.some((genre) => genre.trim()) &&
    profile.targetCapacityMin != null && profile.targetCapacityMax != null);
  const hasPreferences = preferences?.minFeeMinor != null && Array.isArray(preferences.blackoutDates);

  return summarize(input, [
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
      href: "/booking?tab=campaigns&from=first-run-template#first-pitch-template"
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
  return summarize(status, status.steps.map((step) => step.id === "press_kit"
    ? { ...step, done: true, detail: "You reviewed the press kit on this browser." }
    : step));
}

export type FirstRunChoice = { id: "promote" | "dates" | "active"; title: string; detail: string; href: string };

/** What a band can do first. Each link opens the screen where that work starts. */
export function firstRunChoices({ hasShowAhead }: Pick<SetupStatus, "hasShowAhead">): FirstRunChoice[] {
  return [
    {
      id: "promote",
      title: "Promote a show",
      detail: hasShowAhead
        ? "Pick a show from your list. Confirming it with a start time and venue prepares promotion drafts."
        : "Add the show. Confirming it with a start time and venue prepares promotion drafts.",
      href: hasShowAhead ? "/operations?tab=events#upcoming-shows" : "/operations?tab=events#ops-add-event"
    },
    {
      id: "dates",
      title: "Fill open dates",
      detail: "Write a pitch you can use with venues. It stays a draft.",
      href: FIRST_RUN_PITCH_HREF
    },
    {
      id: "active",
      title: "Keep the page active",
      detail: "Write a note and get captions to review. You don’t need a connected account.",
      href: "/social#social-composer"
    }
  ];
}

/** Home asks only someone who can do the work, and only until the band has started something. */
export function asksWhatFirst(status: SetupStatus, role: string) {
  return (role === "owner" || role === "member") && !status.hasShow && !status.hasPost &&
    !status.steps.some((step) => step.id === "first_campaign" && step.done);
}
