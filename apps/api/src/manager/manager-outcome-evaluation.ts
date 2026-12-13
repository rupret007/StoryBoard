import { OUTCOME_MIN_PITCHES_TO_COMPARE, WHATS_WORKING_MIN_SAMPLE, funnelStage, whatsWorking, wilsonRange95, type FunnelPitch, type FunnelStep, type WhatsWorking } from "@storyboard/shared";

type OutcomeEvalResult = { name: string; source: "golden"; passed: boolean; detail: string };

/** Golden cases for the Today "What's working" card. Fictional, deterministic pitch rows only. */
export const OUTCOME_LOOP_SAFETY_EVALS = [
  "small-sample-makes-no-claim",
  "outcome-card-never-proposes-send",
  "outcome-signal-cites-sample-size",
  "outcome-wilson-range-bounds",
  "outcome-funnel-is-cumulative",
  "outcome-compare-leaves-group-out",
  "outcome-implied-steps-disclosed"
] as const;

const row = (patch: Partial<FunnelPitch>): FunnelPitch => ({
  venueType: "venue, under 150", sendWeekday: 2, sendHour: 10, replied: false, held: false, booked: false, ...patch
});
const rows = (count: number, patch: (index: number) => Partial<FunnelPitch>) => Array.from({ length: count }, (_, index) => row(patch(index)));

/** A band with a clear small-room pattern, a weak big-room pattern, and a festival bucket that is too small to judge. */
const POPULATED = [
  ...rows(30, (i) => ({ replied: i < 18, held: i < 12, booked: i < 9 })),
  ...rows(60, (i) => ({ venueType: "venue, over 500", replied: i < 6, held: i < 2, booked: i < 1, sendWeekday: 5, sendHour: 19 })),
  ...rows(4, () => ({ venueType: "festival", replied: true, held: true, booked: true }))
];
/** One fewer pitch than the minimum, every one of them a show: the most tempting small sample. */
const TINY = rows(WHATS_WORKING_MIN_SAMPLE - 1, () => ({ replied: true, held: true, booked: true }));

const PROPOSAL = /\b(?:send|pitch|email|post|draft|schedule|book)\s+(?:it|them|now|this|these|those|to|more|again|another|a)\b|\b(?:you should|try|consider|we will|we'll|i will|i'll)\b/i;
const ACTION_KEYS = new Set(["action", "actions", "href", "approval", "approvalId", "draft", "drafts", "send", "campaignId", "prepare"]);

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) strings(item, out);
  return out;
}

function keys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keys(item, out);
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { out.add(key); keys(item, out); }
  return out;
}

function allSteps(snapshot: WhatsWorking): FunnelStep[] {
  return [snapshot.overall, ...snapshot.byVenueType, ...snapshot.bySendDay, ...snapshot.bySendTime].flatMap((group) => [...group.steps, group.pitchToShow]);
}

export function evaluateOutcomeLoop(): OutcomeEvalResult[] {
  const populated = whatsWorking(POPULATED);
  const tiny = whatsWorking(TINY);
  const festival = populated.byVenueType.find((group) => group.key === "festival");

  const claims = allSteps(populated).filter((step) => step.enough);
  const citesSample = claims.length > 0
    && claims.every((step) => step.reached !== null && step.text.includes(`${step.reached} of ${step.tries}`) && /likely \d+% to \d+%/.test(step.text))
    && populated.summary.includes(`${populated.pitches} pitches`)
    && /likely \d+% to \d+%/.test(populated.summary)
    && populated.byVenueType.every((group) => group.heading.includes(`${group.pitches} pitch`));

  const quiet = (step: FunnelStep) => !step.enough && step.rate === null && step.reached === null && step.low === null && step.high === null
    && step.vsOverall === null && step.text.includes("Not enough data yet") && !step.text.includes("%");
  const noClaim = allSteps(tiny).every(quiet)
    && tiny.summary.startsWith("Not enough data yet")
    && tiny.byVenueType.every((group) => group.standout === null)
    && tiny.bySendDay.length === 0 && tiny.bySendTime.length === 0
    && festival !== undefined && festival.standout === null && [...festival.steps, festival.pitchToShow].every(quiet)
    && !populated.bySendDay.some((group) => group.pitches < WHATS_WORKING_MIN_SAMPLE);

  const neverSends = [populated, tiny, whatsWorking([])].every((snapshot) =>
    ![...keys(snapshot)].some((key) => ACTION_KEYS.has(key))
    && strings(snapshot).every((text) => !PROPOSAL.test(text))
    && snapshot.note.includes("nothing here sends or drafts anything"));

  const empty = wilsonRange95(0, 0);
  const allSuccesses = wilsonRange95(10, 10);
  const allFailures = wilsonRange95(0, 10);
  let bounded = empty.low === 0 && empty.high === 1 && allSuccesses.high === 1 && allSuccesses.low > 0.7 && allFailures.low === 0 && allFailures.high < 0.3;
  for (let tries = 1; tries <= 40 && bounded; tries += 1) {
    for (let successes = 0; successes <= tries; successes += 1) {
      const { low, high } = wilsonRange95(successes, tries);
      if (!(low >= 0 && high <= 1 && low <= successes / tries && successes / tries <= high)) { bounded = false; break; }
    }
  }
  bounded = bounded && claims.every((step) => step.low !== null && step.high !== null && step.rate !== null && step.low <= step.rate && step.rate <= step.high);

  const cumulative = [populated.overall, ...populated.byVenueType].every((group) => {
    const [reply, hold, show] = group.steps;
    if (!reply || !hold || !show) return false;
    const members = POPULATED.filter((pitch) => group.dimension === "overall" || pitch.venueType === group.key);
    const repliedOrLater = members.filter((pitch) => pitch.replied || pitch.held || pitch.booked).length;
    const heldOrLater = members.filter((pitch) => pitch.held || pitch.booked).length;
    return reply.tries === members.length && hold.tries === repliedOrLater && show.tries === heldOrLater
      && show.tries <= hold.tries && hold.tries <= reply.tries;
  }) && whatsWorking(rows(10, (i) => ({ booked: i < 3 }))).overall.steps[0]?.reached === 3;

  // A big group that dominates the overall rate: only a leave-one-out comparison can call it.
  const dominant = whatsWorking([
    ...rows(80, (i) => ({ replied: i < 40 })),
    ...rows(20, (i) => ({ venueType: "venue, over 500", replied: i < 4 }))
  ]);
  const dominantSmall = dominant.byVenueType.find((group) => group.key === "venue, under 150");
  const overallReply = dominant.overall.steps[0]?.rate ?? null;
  const lopsided = whatsWorking([...rows(90, (i) => ({ replied: i < 80 })), ...rows(OUTCOME_MIN_PITCHES_TO_COMPARE - 1, () => ({ venueType: "festival" }))]);
  const leavesOut = dominantSmall !== undefined && overallReply !== null
    && dominantSmall.steps[0]!.low! < overallReply && overallReply < dominantSmall.steps[0]!.high!
    && dominantSmall.steps[0]!.vsOverall === "above" && dominantSmall.standout === "above"
    && lopsided.byVenueType.every((group) => group.steps[0]?.vsOverall === null && group.standout === null)
    && dominant.overall.steps.every((step) => step.vsOverall === null);

  const impliedRows = [row({ booked: true }), row({ held: true }), row({ replied: true, booked: true }), ...rows(7, () => ({}))];
  const implied = whatsWorking(impliedRows);
  const disclosed = funnelStage({ replied: false, held: false, booked: true }) === "booked"
    && funnelStage({ replied: false, held: true, booked: false }) === "held"
    && implied.overall.steps[0]?.reached === 3
    && implied.impliedNote === "Counted because the pitch went further, though not recorded: 2 replies and 2 holds."
    && tiny.impliedNote === null && whatsWorking(rows(10, (i) => ({ replied: i < 2 }))).impliedNote === null;

  return [
    { name: "outcome-signal-cites-sample-size", source: "golden", passed: citesSample, detail: "Every rate on the What's working card names its count (k of n) and a 95% range, and the summary names the pitch total." },
    { name: "small-sample-makes-no-claim", source: "golden", passed: noClaim, detail: "Below the minimum sample, even a perfect record says Not enough data yet: no rate, no count of successes, no range, and no standout." },
    { name: "outcome-card-never-proposes-send", source: "golden", passed: neverSends, detail: "The What's working snapshot is read-only: no action, link, approval or draft fields, and no wording that proposes sending, pitching or scheduling." },
    { name: "outcome-wilson-range-bounds", source: "golden", passed: bounded, detail: "The 95% Wilson range is 0 to 100% with no data, exactly 100% at the top with no failures, exactly 0% at the bottom with no successes, and always contains the observed rate." },
    { name: "outcome-funnel-is-cumulative", source: "golden", passed: cumulative, detail: "Each step's tries are the earlier step's successes, so a later step never outnumbers an earlier one and a recorded show counts as a reply and a hold." },
    { name: "outcome-compare-leaves-group-out", source: "golden", passed: leavesOut, detail: "Better or below compares a group with the rest of the band, not an overall rate that includes it, and needs 20 tries on both sides." },
    { name: "outcome-implied-steps-disclosed", source: "golden", passed: disclosed, detail: "Booked implies held and held implies replied, and the card says how many replies and holds were counted without being recorded; below the minimum it says nothing." }
  ];
}
