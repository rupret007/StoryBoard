import { BOOKING_SETUP_HREF } from "./setup-status";

export const BOOKING_LOOP_FOLLOW_UP_DAYS = 7;
export const BOOKING_LOOP_TARGET_LIMIT = 10;
export const BOOKING_LOOP_ITEM_LIMIT = 5;

export type BookingLoopItem = { id: string; label: string; detail: string; href: string };

const pipelineStepTitles = {
  offers: "Offers to answer",
  holds: "Holds to confirm or release",
  stalled: "Conversations going quiet",
  advance: "Confirmed shows to advance",
  settle: "Shows to settle",
  venue_recontact_due: "Venues due to contact",
  venue_season_opening: "Venue programming opens soon"
} as const;
type PipelineStepKey = keyof typeof pipelineStepTitles;
type VenueStepKey = "venue_recontact_due" | "venue_season_opening";
type PipelineStep = {
  count: number;
  items: BookingLoopItem[];
  href: string;
};
export type BookingLoopPipeline = Record<Exclude<PipelineStepKey, VenueStepKey>, PipelineStep> &
  Partial<Record<VenueStepKey, PipelineStep>>;

export type BookingLoopTarget = {
  id: string;
  name: string;
  city: string;
  kind: "venue" | "prospect";
  fitScore: number | null;
};

export function buildBookingLoop(input: {
  artistId: string;
  replyCount: number;
  campaignFollowUpCount: number;
  pipelineFollowUpCount: number;
  targets: BookingLoopTarget[];
  hasPitchTemplate: boolean;
  hasReadyProspect: boolean;
  pendingPitchCount: number;
  pipeline?: BookingLoopPipeline;
}) {
  const pipelineStep = (key: PipelineStepKey) => {
    const step = input.pipeline?.[key];
    return step ? [{
      ...step,
      id: key,
      key,
      title: pipelineStepTitles[key],
      items: step.items.slice(0, BOOKING_LOOP_ITEM_LIMIT)
    }] : [];
  };
  const targets = [...input.targets]
    .sort((a, b) =>
      (b.fitScore ?? -Infinity) - (a.fitScore ?? -Infinity) ||
      a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    )
    .slice(0, BOOKING_LOOP_TARGET_LIMIT);
  const steps = [
    {
      id: "replies",
      title: "Replies to handle",
      count: input.replyCount,
      detail: input.replyCount
        ? "Review new replies in the Booking inbox and draft a response where needed."
        : "No new replies need attention.",
      href: "/booking-inbox"
    },
    ...pipelineStep("offers"),
    ...pipelineStep("holds"),
    {
      id: "follow-ups",
      title: "Follow-ups due",
      count: input.campaignFollowUpCount + input.pipelineFollowUpCount,
      detail: input.campaignFollowUpCount || input.pipelineFollowUpCount
        ? `Follow up on recorded outreach older than ${BOOKING_LOOP_FOLLOW_UP_DAYS} days that is still waiting for a reply.`
        : "No recorded outreach is due for a follow-up.",
      href: input.pipelineFollowUpCount ? "/booking" : "/booking-campaigns",
      secondaryHref: input.pipelineFollowUpCount && input.campaignFollowUpCount ? "/booking-campaigns" : null
    },
    ...pipelineStep("advance"),
    ...pipelineStep("settle"),
    ...pipelineStep("stalled"),
    ...pipelineStep("venue_recontact_due"),
    ...pipelineStep("venue_season_opening"),
    {
      id: "targets",
      title: "Next targets",
      count: targets.length,
      detail: targets.length
        ? "Start with your highest-fit venues and leads that have no pitch underway."
        : "Add a venue or look for new leads in Find shows.",
      href: "/prospects"
    },
    {
      id: "draft",
      title: "Draft this week’s batch",
      count: Number(input.hasPitchTemplate && (targets.length > 0 || input.hasReadyProspect)),
      detail: !input.hasPitchTemplate
        ? "A band owner can save a starter first-pitch template in Pitch campaigns."
        : targets.length || input.hasReadyProspect
          ? "Start with your saved first-pitch template, add recipients, and request approval for the drafts."
          : "Your saved template is ready when you have new targets.",
      href: input.hasPitchTemplate
        ? "/booking?tab=campaigns&from=weekly-loop#new-campaign"
        : "/booking?tab=campaigns#first-pitch-template"
    },
    {
      id: "approvals",
      title: "Review drafts in Approvals",
      count: input.pendingPitchCount,
      detail: input.pendingPitchCount
        ? "Review pitch drafts awaiting a decision in Approvals."
        : "No pitch drafts are awaiting review.",
      href: "/approvals#pending-decisions"
    }
  ] as const;
  const nextStepId = steps.find((step) => {
    if (step.id === "targets" && input.hasReadyProspect && input.hasPitchTemplate) return false;
    return step.count > 0;
  })?.id ?? null;
  return {
    artistId: input.artistId,
    steps,
    nextStepId,
    targets,
    firstRun: nextStepId === null && !input.hasPitchTemplate
      ? {
          message: "Ready to start booking? Set up your booking profile, venues, and first pitch.",
          href: BOOKING_SETUP_HREF
        }
      : null
  };
}

export type BookingLoop = ReturnType<typeof buildBookingLoop>;
