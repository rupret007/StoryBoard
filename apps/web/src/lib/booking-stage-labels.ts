/** Plain-English labels for stored booking stages. The keys stay the recorded values. */
export const bookingStageLabels = {
  target: "Want to play",
  outreach: "Pitched",
  conversation: "Talking",
  nurture: "Maybe later",
  offer: "Offer",
  hold: "On hold",
  confirmed: "Booked",
  closed: "Done"
} as const;

export type BookingStageLabelKey = keyof typeof bookingStageLabels;

export function bookingStageLabel(stage: string | null | undefined) {
  if (!stage) return "Not recorded";
  if (Object.hasOwn(bookingStageLabels, stage)) return bookingStageLabels[stage as BookingStageLabelKey];
  return stage.replaceAll("_", " ");
}

/** Plain-English labels for venue research statuses. */
export const prospectStatusLabels = {
  discovered: "Found",
  qualified: "Worth a pitch",
  disqualified: "Skip",
  converted: "In booking"
} as const;

export type ProspectStatusLabelKey = keyof typeof prospectStatusLabels;

export function prospectStatusLabel(status: string | null | undefined) {
  if (!status) return "Not recorded";
  if (Object.hasOwn(prospectStatusLabels, status)) return prospectStatusLabels[status as ProspectStatusLabelKey];
  return status.replaceAll("_", " ");
}
