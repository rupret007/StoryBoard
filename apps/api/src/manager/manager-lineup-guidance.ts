/**
 * Where a bandleader records who plays.
 *
 * A band adds people on Band profile, not in Manager. A band whose recorded
 * people are all inactive reactivates them there; telling that band to add
 * people invites duplicates. Every Manager answer about availability, the
 * lineup, or a venue package uses this one wording when nobody is active.
 */
export type ManagerLineupFacts = { members: readonly unknown[]; inactivePeople?: number };

export function managerLineupGuidance(facts: ManagerLineupFacts): { reason: string; nextStep: string } | null {
  if (facts.members.length) return null;
  if (facts.inactivePeople) {
    return {
      reason: "Every recorded person is inactive, so no active lineup is available.",
      nextStep: "Open Band profile and tap Reactivate for each person who plays."
    };
  }
  return {
    reason: "No active lineup is recorded.",
    nextStep: "Open Band profile and add each person who plays."
  };
}

/** "Who is available?" and "Who is in the lineup?", however the person words the rest. */
export function managerQuestionAsksWhoIsAvailable(question: string) {
  const text = question.replaceAll("’", "'");
  return /\bwho(?:'s| is| are)\b[^?]*\b(?:available|availability)\b/i.test(text)
    || /\bwho(?:'s| is| are)\b[^?]*\b(?:in|on)\s+(?:the|our|this)\s+lineup\b/i.test(text);
}
